"""Phase I supervised fine-tuning. This script does not run GRPO."""

from __future__ import annotations

import argparse
import json
import platform
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "python"))
sys.path.insert(0, str(ROOT / "training"))

DEFAULT_MODEL = "Qwen/Qwen3.5-0.8B"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--compiler", default=str(ROOT.parent / "presentation-compiler"))
    parser.add_argument("--dataset", default=None)
    parser.add_argument("--output", default="/kaggle/working/nela-phase1" if Path("/kaggle/working").is_dir() else str(ROOT / "output" / "sft-run"))
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--epochs", type=float, default=2)
    parser.add_argument("--learning-rate", type=float, default=2e-4)
    parser.add_argument("--max-length", type=int, default=2048)
    args = parser.parse_args()
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    from build_sft_targets import main as build_main

    saved = sys.argv
    sys.argv = ["build_sft_targets.py", "--compiler", args.compiler, "--output", str(output / "data")]
    if args.dataset:
        sys.argv.extend(["--dataset", args.dataset])
    code = build_main()
    sys.argv = saved
    if code != 0:
        return code
    summary = json.loads((output / "data" / "sft_summary.json").read_text(encoding="utf-8"))
    metadata = {
        "phase": "sft",
        "grpo": False,
        "schema_version": "1.0.0",
        "model": args.model,
        "python": platform.python_version(),
        "epochs": args.epochs,
        "learning_rate": args.learning_rate,
        "max_length": args.max_length,
        "seed": 17,
        "constrained_decoding": False,
        **summary,
    }
    (output / "run_metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    if args.dry_run:
        print("Dry run finished. No model weights were updated.")
        return 0
    return train_sft(args, output)


def train_sft(args: argparse.Namespace, output: Path) -> int:
    try:
        import torch
        from datasets import Dataset
        from peft import LoraConfig, TaskType
        from trl import SFTConfig, SFTTrainer
    except Exception as exc:  # noqa: BLE001
        print(f"Training stack is not importable here: {exc}", file=sys.stderr)
        print("GPU SFT was not executed.", file=sys.stderr)
        return 3
    if not torch.cuda.is_available():
        print("No CUDA GPU is visible. Refusing to start SFT on CPU.", file=sys.stderr)
        return 3
    rows = []
    for line in (output / "data" / "train.jsonl").read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        sample = json.loads(line)
        if not sample.get("target_json"):
            continue
        rows.append({
            "messages": [
                {"role": "user", "content": sample["prompt"]},
                {"role": "assistant", "content": json.dumps(sample["target_json"], ensure_ascii=False)},
            ]
        })
    if not rows:
        print("No supervised targets are available.", file=sys.stderr)
        return 3
    lora = LoraConfig(
        task_type=TaskType.CAUSAL_LM,
        r=16,
        lora_alpha=32,
        lora_dropout=0.05,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj"],
    )
    config = SFTConfig(
        output_dir=str(output / "checkpoints"),
        num_train_epochs=args.epochs,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=8,
        learning_rate=args.learning_rate,
        max_length=args.max_length,
        logging_steps=1,
        save_strategy="epoch",
        bf16=torch.cuda.is_bf16_supported(),
        seed=17,
        report_to=[],
    )
    trainer = SFTTrainer(
        model=args.model,
        args=config,
        train_dataset=Dataset.from_list(rows),
        peft_config=lora,
    )
    trainer.train()
    trainer.save_model(str(output / "adapter"))
    print(f"Saved adapter to {output / 'adapter'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
