"""TRL GRPO entry. The reward function calls the rendered-deck judge and raises if the judge is down."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from phase2.config import Phase2Config
from phase2.reward.aggregate import RewardRecord
from phase2.reward.evaluate import evaluate_candidate
from phase2.reward.openrouter_judge import JudgeUnavailable, OpenRouterJudge


def make_reward_function(config: Phase2Config, judge: OpenRouterJudge, output_dir: Path, node_bin: str = "node"):
    """Sync reward with the TRL 0.29 signature. Infrastructure errors propagate."""

    def reward(prompts: list, completions: list, completion_ids: list | None = None, trainer_state: object = None, **kwargs: Any) -> list[float]:
        del completion_ids
        from nela_validator import NelaPresentationValidator

        texts = [_completion_text(item) for item in completions]
        briefs = kwargs.get("slm_input_prompt") or kwargs.get("brief") or prompts
        sample_ids = kwargs.get("sample_id") or [f"row-{index}" for index in range(len(texts))]
        counts = kwargs.get("expected_slide_count")
        if not isinstance(briefs, list) or len(briefs) != len(texts):
            raise RuntimeError("GRPO reward did not receive one brief per completion")
        state = trainer_state if trainer_state is not None else kwargs.get("trainer_state")
        step = int(getattr(state, "global_step", 0) or 0)
        totals: list[float] = []
        with NelaPresentationValidator(config.compiler_path, node_bin=node_bin) as validator:
            results = validator.validate_batch(
                texts,
                expected_slide_count=counts if isinstance(counts, list) else None,
                kind="deck",
            )
            for index, (text, result) in enumerate(zip(texts, results)):
                if result.infrastructure_error:
                    raise RuntimeError(str(result.infrastructure_error))
                record = evaluate_candidate(
                    candidate_json=text,
                    brief=str(briefs[index]),
                    sample_id=str(sample_ids[index] if isinstance(sample_ids, list) else sample_ids),
                    candidate_id=f"step{step:05d}-{index}",
                    validation={
                        "json_parse_valid": result.json_parse_valid,
                        "schema_valid": result.schema_valid,
                        "renderer_compatible": result.renderer_compatible,
                    },
                    config=config,
                    judge=judge,
                    output_dir=output_dir / "rollouts",
                    node_bin=node_bin,
                )
                _append_metric(output_dir, record)
                totals.append(record.total)
        return totals

    return reward


def build_trainer(config: Phase2Config, train_rows: list[dict[str, Any]]):
    """Construct a real TRL GRPOTrainer. Import happens here so reward tests stay free of torch."""
    if config.dry_run:
        raise RuntimeError("dry_run does not construct a trainer")
    try:
        import torch
        from datasets import Dataset
        from peft import LoraConfig, PeftModel, TaskType, get_peft_model
        from transformers import AutoConfig, AutoTokenizer
        import transformers
        from trl import GRPOConfig, GRPOTrainer
    except ImportError as exc:
        raise RuntimeError(f"GRPO training imports failed: {exc}") from exc
    if not torch.cuda.is_available():
        raise RuntimeError("Phase II GRPO requires a CUDA GPU. This machine has none.")
    judge = OpenRouterJudge(
        model=config.resolved_judge_model(),
        cache_dir=config.output_path() / "judge-cache",
        max_requests=config.limits.max_judge_requests,
        max_spend_usd=config.limits.max_judge_spend_usd,
        timeout_seconds=config.limits.request_timeout_seconds,
        max_retries=config.limits.max_retries,
        max_images=config.limits.max_images_per_request,
        max_tokens=config.limits.max_completion_tokens,
        image_max_edge=config.limits.image_max_edge,
    )
    tokenizer = AutoTokenizer.from_pretrained(config.adapter_path or config.base_model)
    architecture = AutoConfig.from_pretrained(config.base_model).architectures[0]
    model_cls = getattr(transformers, architecture)
    dtype = torch.float16
    base = model_cls.from_pretrained(config.base_model, torch_dtype=dtype, device_map="auto")
    if config.adapter_path:
        model = PeftModel.from_pretrained(base, config.adapter_path, is_trainable=True)
    else:
        model = get_peft_model(base, LoraConfig(
            task_type=TaskType.CAUSAL_LM, r=16, lora_alpha=32, lora_dropout=0.05,
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj"],
        ))
    args = GRPOConfig(
        output_dir=str(config.output_path() / "checkpoints"),
        learning_rate=config.learning_rate,
        num_train_epochs=1,
        per_device_train_batch_size=1,
        generation_batch_size=config.num_generations,
        num_generations=config.num_generations,
        temperature=config.temperature,
        max_completion_length=config.max_completion_tokens,
        beta=config.beta,
        fp16=True,
        gradient_checkpointing=True,
        logging_steps=1,
        save_strategy="steps",
        save_steps=5,
        report_to=[],
        seed=17,
    )
    reward_fn = make_reward_function(config, judge, config.output_path())
    dataset = Dataset.from_list([{
        "prompt": [{"role": "user", "content": row["prompt"]}],
        "slm_input_prompt": row["slm_input_prompt"],
        "sample_id": row["sample_id"],
        "expected_slide_count": row["expected_slide_count"],
    } for row in train_rows])
    trainer = GRPOTrainer(
        model=model,
        reward_funcs=reward_fn,
        args=args,
        train_dataset=dataset,
        processing_class=tokenizer,
    )
    return trainer, judge


def _completion_text(completion: object) -> str:
    if isinstance(completion, str):
        return completion
    if isinstance(completion, list) and completion and isinstance(completion[0], dict):
        content = completion[0].get("content")
        if isinstance(content, str):
            return content
    if isinstance(completion, dict) and isinstance(completion.get("content"), str):
        return str(completion["content"])
    return str(completion)


def _append_metric(output_dir: Path, record: RewardRecord) -> None:
    path = output_dir / "training_metrics.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record.as_dict()) + "\n")


__all__ = ["JudgeUnavailable", "build_trainer", "make_reward_function"]
