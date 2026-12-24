import json, random, shutil
from collections import Counter
from pathlib import Path

import torch
from peft import LoraConfig, PeftModel, get_peft_model
from typed_plan import score_text

OUT = Path("/kaggle/working/nela-typed-sft")
if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)
COMPILE = OUT / "compile"

VAL_IDS = ["prompt-016", "prompt-001", "prompt-031", "prompt-011", "prompt-070", "prompt-007", "prompt-073", "prompt-050"]
EXCLUDED = {"prompt-004"}
EPOCHS = 3
LR = 5e-5
MAX_NEW_TOKENS = 768
SEED = 17

train_rows = [row for row in ROWS if row["train"] and row["sample_id"] not in set(VAL_IDS) and row["sample_id"] not in EXCLUDED]
val_rows = [row for row in ROWS if row["sample_id"] in VAL_IDS]
dev_rows = [row for row in ROWS if not row["train"]]
held_rows = [row for row in ROWS if row["sample_id"] in EXCLUDED]
if len(train_rows) != 71 or len(val_rows) != 8 or len(dev_rows) != 20 or len(held_rows) != 1:
    raise SystemExit(f"Unexpected split train={len(train_rows)} val={len(val_rows)} dev={len(dev_rows)} held={len(held_rows)}")
random.Random(SEED).shuffle(train_rows)
TOTAL_STEPS = len(train_rows) * EPOCHS
CHECKPOINTS = sorted({max(1, round(fraction * TOTAL_STEPS)) for fraction in (0.25, 0.5, 0.75, 1)})
print("steps", TOTAL_STEPS, "checkpoints", CHECKPOINTS, flush=True)


def token_ids(messages, add_generation_prompt):
    encoded = tokenizer.apply_chat_template(messages, add_generation_prompt=add_generation_prompt, tokenize=True, return_tensors="pt")
    if hasattr(encoded, "input_ids"):
        return encoded.input_ids[0]
    if isinstance(encoded, dict):
        return encoded["input_ids"][0]
    return encoded[0]


def inspect_example(row):
    messages = row["messages"]
    target = messages[1]["content"]
    full = token_ids(messages, False)
    prompt = token_ids(messages[:1], True)
    prompt_len = int(prompt.shape[-1])
    prefix = bool(full.shape[-1] >= prompt_len and torch.equal(full[:prompt_len], prompt))
    supervised = full[prompt_len:] if prefix else full[:0]
    decoded = tokenizer.decode(supervised, skip_special_tokens=False) if prefix else ""
    hf_supervised = None
    try:
        encoded = tokenizer.apply_chat_template(messages, tokenize=True, return_dict=True, return_assistant_tokens_mask=True, add_generation_prompt=False)
        mask = encoded["assistant_masks"]
        if hasattr(mask, "shape") and len(mask.shape) == 2:
            mask = mask[0]
        hf_supervised = int(sum(int(item) for item in mask))
    except Exception as exc:
        hf_supervised = type(exc).__name__
    return {
        "sample_id": row["sample_id"],
        "full_tokens": int(full.shape[-1]),
        "prompt_is_prefix": prefix,
        "supervised_tokens": int(supervised.numel()) if prefix else 0,
        "supervised_contains_target": bool(prefix and target in tokenizer.decode(supervised, skip_special_tokens=True)),
        "supervised_ends_with_im_end": bool(prefix and "<|im_end|>" in decoded),
        "hf_assistant_mask_tokens": hf_supervised,
    }


def generate_texts(model, rows):
    was_training = model.training
    model.eval()
    if hasattr(model, "gradient_checkpointing_disable"):
        model.gradient_checkpointing_disable()
    model.config.use_cache = True
    texts = []
    for row in rows:
        encoded = tokenizer.apply_chat_template([row["messages"][0]], add_generation_prompt=True, return_tensors="pt", return_dict=True)
        encoded = {key: value.to(model.device) for key, value in encoded.items() if torch.is_tensor(value)}
        prompt_len = int(encoded["input_ids"].shape[-1])
        with torch.no_grad():
            output = model.generate(**encoded, max_new_tokens=MAX_NEW_TOKENS, do_sample=False)
        texts.append(tokenizer.decode(output[0][prompt_len:], skip_special_tokens=True))
    model.config.use_cache = False
    if was_training and hasattr(model, "gradient_checkpointing_enable"):
        model.gradient_checkpointing_enable()
        model.train()
    return texts


def train_batch(model, row):
    messages = row["messages"]
    full = token_ids(messages, False)
    prompt = token_ids(messages[:1], True)
    if full.shape[-1] < prompt.shape[-1] or not torch.equal(full[: prompt.shape[-1]], prompt):
        raise RuntimeError("Training prompt is not the inference prompt prefix.")
    input_ids = full.unsqueeze(0).to(model.device)
    labels = input_ids.clone()
    labels[0, : prompt.shape[-1]] = -100
    attention = torch.ones_like(input_ids)
    with torch.amp.autocast("cuda"):
        loss = model(input_ids=input_ids, attention_mask=attention, labels=labels, use_cache=False).loss
    return loss


def layout_of(slide):
    if not isinstance(slide, dict):
        return None
    ids = slide.get("content_ids")
    heading = ids[0] if isinstance(ids, list) and ids else None
    return slide.get("layout"), heading


def layout_metrics(rows, scored):
    gold_counts = Counter()
    pred_counts = Counter()
    confusion = Counter()
    recall_hit = Counter()
    recall_gold = Counter()
    opportunity_hit = Counter()
    opportunity_possible = Counter()
    for row, item in zip(rows, scored):
        gold = json.loads(row["messages"][1]["content"])
        allowed = set()
        for line in row["messages"][0]["content"].splitlines():
            if line.startswith("Allowed layouts"):
                allowed = {part.strip() for part in line.split(":", 1)[1].strip().rstrip(".").split(", ")}
        pred = item.get("plan")
        pred_slides = pred["slides"] if isinstance(pred, dict) and isinstance(pred.get("slides"), list) else []
        pred_by_heading = {}
        for slide in pred_slides:
            layout, heading = layout_of(slide)
            if layout:
                pred_counts[layout] += 1
            if heading and heading not in pred_by_heading:
                pred_by_heading[heading] = layout
        for slide in gold["slides"]:
            layout, heading = layout_of(slide)
            if not layout:
                continue
            gold_counts[layout] += 1
            recall_gold[layout] += 1
            predicted = pred_by_heading.get(heading, "missing")
            confusion[f"{layout}->{predicted}"] += 1
            if predicted == layout:
                recall_hit[layout] += 1
        used = {layout for layout, _heading in (layout_of(slide) for slide in pred_slides) if layout}
        for layout in ("cards", "stat", "quote", "comparison"):
            if layout in allowed:
                opportunity_possible[layout] += 1
                if layout in used:
                    opportunity_hit[layout] += 1
    return {
        "gold_layouts": dict(gold_counts),
        "predicted_layouts": dict(pred_counts),
        "confusion_by_heading": dict(confusion),
        "recall_by_heading": {layout: [recall_hit[layout], recall_gold[layout]] for layout in recall_gold},
        "layout_used_when_allowed": {layout: [opportunity_hit[layout], opportunity_possible[layout]] for layout in opportunity_possible},
    }


def evaluate(name, model, rows, step):
    texts = generate_texts(model, rows)
    scored = []
    for index, (row, text) in enumerate(zip(rows, texts)):
        item = score_text(text, row["messages"][0]["content"], CLI, COMPILE / f"{name}-{step}-{row['sample_id']}")
        try:
            item["plan"] = json.loads(text.strip()) if item["parse"] else None
        except json.JSONDecodeError:
            item["plan"] = None
        item["sample_id"] = row["sample_id"]
        item["text"] = text[:2000]
        scored.append(item)
        if item["compiler"]:
            source = COMPILE / f"{name}-{step}-{row['sample_id']}" / "deck.pptx"
            if source.exists():
                dest = OUT / "pptx" / name / f"step-{step}"
                dest.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, dest / f"{row['sample_id']}.pptx")
    summary = {key: sum(int(bool(item[key])) for item in scored) for key in ("parse", "schema", "ids_exist", "type_ok", "compiler")}
    summary["n"] = len(scored)
    summary["coverage_mean"] = sum(float(item["coverage"]) for item in scored) / len(scored)
    record = {"name": name, "step": step, "summary": summary, "layouts": layout_metrics(rows, scored), "rows": scored}
    print(name, "step", step, summary, flush=True)
    return record


def selection_key(record):
    summary = record["summary"]
    return (summary["compiler"], summary["type_ok"], summary["coverage_mean"], summary["schema"])


def prepare(model):
    if hasattr(model, "enable_input_require_grads"):
        model.enable_input_require_grads()
    model.gradient_checkpointing_enable()
    model.config.use_cache = False
    model.train()


def probe(model, row):
    loss = train_batch(model, row)
    loss.backward()
    norms = []
    for name, param in model.named_parameters():
        if param.requires_grad and "lora_" in name:
            norms.append(None if param.grad is None else float(param.grad.detach().float().norm()))
    model.zero_grad(set_to_none=True)
    report = {
        "lora_tensors": len(norms),
        "nonzero": sum(item is not None and item > 0 for item in norms),
        "max_norm": max((item or 0) for item in norms) if norms else 0,
        "adapters": list(getattr(model, "peft_config", {})),
    }
    print("gradients", report, flush=True)
    if report["nonzero"] == 0:
        raise SystemExit("LoRA parameters received no gradient.")
    return report


def run_training(name, model):
    prepare(model)
    gradients = probe(model, train_rows[0])
    optimizer = torch.optim.AdamW((param for param in model.parameters() if param.requires_grad), lr=LR, weight_decay=0)
    scaler = torch.amp.GradScaler("cuda")
    losses = []
    checkpoints = []
    for step in range(1, TOTAL_STEPS + 1):
        optimizer.zero_grad(set_to_none=True)
        loss = train_batch(model, train_rows[(step - 1) % len(train_rows)])
        scaler.scale(loss).backward()
        scaler.step(optimizer)
        scaler.update()
        losses.append(float(loss.detach()))
        if step not in CHECKPOINTS:
            continue
        print("checkpoint", name, step, "loss", losses[-1], flush=True)
        checkpoints.append({
            "step": step,
            "loss": losses[-1],
            "val": evaluate(f"{name}-val", model, val_rows, step),
            "dev": evaluate(f"{name}-dev", model, dev_rows, step),
            "prompt004": evaluate(f"{name}-p004", model, held_rows, step),
        })
        model.save_pretrained(OUT / name / f"step-{step}")
        snapshot = {"name": name, "gradients": gradients, "checkpoints": checkpoints, "selected": None}
        (OUT / f"{name}.json").write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
    best = max(selection_key(item["val"]) for item in checkpoints)
    selected = min((item for item in checkpoints if selection_key(item["val"]) == best), key=lambda item: item["step"])
    result = {"name": name, "gradients": gradients, "losses": losses, "checkpoints": checkpoints, "selected_step": selected["step"], "selected_by": "validation compiler, type, coverage, schema; earliest tie"}
    (OUT / f"{name}.json").write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    model.save_pretrained(OUT / name / "selected")
    return result


mask_report = [inspect_example(row) for row in train_rows]
(OUT / "mask.json").write_text(json.dumps(mask_report), encoding="utf-8")
if not all(item["prompt_is_prefix"] and item["supervised_contains_target"] and item["supervised_ends_with_im_end"] for item in mask_report):
    raise SystemExit("Train and inference serialization do not match. No weight update.")
print("mask ok", "max_tokens", max(item["full_tokens"] for item in mask_report), "hf", mask_report[0]["hf_assistant_mask_tokens"], flush=True)

control_rows = {"val": val_rows, "dev": dev_rows, "prompt004": held_rows}
controls = {"base": {}, "v6": {}}
base_model = base
for split_name, split_rows in control_rows.items():
    controls["base"][split_name] = evaluate("base-" + split_name, base_model, split_rows, 0)
v6_model = PeftModel.from_pretrained(base_model, V6_PATH, is_trainable=False)
print("v6 adapters", list(v6_model.peft_config), flush=True)
for split_name, split_rows in control_rows.items():
    controls["v6"][split_name] = evaluate("v6-" + split_name, v6_model, split_rows, 0)
(OUT / "controls.json").write_text(json.dumps(controls, ensure_ascii=False), encoding="utf-8")
del v6_model
del base_model
del base
torch.cuda.empty_cache()
base_model = load_base()

adapter_config = json.loads((Path(V6_PATH) / "adapter_config.json").read_text())
lora = LoraConfig(
    r=adapter_config["r"],
    lora_alpha=adapter_config["lora_alpha"],
    lora_dropout=adapter_config["lora_dropout"],
    target_modules=adapter_config["target_modules"],
    bias=adapter_config.get("bias", "none"),
    task_type=adapter_config.get("task_type", "CAUSAL_LM"),
)
print("lora", lora.r, lora.lora_alpha, lora.target_modules, flush=True)
fresh = get_peft_model(base_model, lora)
fresh_result = run_training("fresh", fresh)
del fresh
del base_model
torch.cuda.empty_cache()

base_model = load_base()
continued = PeftModel.from_pretrained(base_model, V6_PATH, is_trainable=True)
print("continuation adapters", list(continued.peft_config), flush=True)
if len(continued.peft_config) != 1:
    raise SystemExit("Continuation loaded more than one adapter.")
continued_result = run_training("v6_continuation", continued)
del continued

report = {
    "split": {"train": 71, "validation": VAL_IDS, "development": "prompt-081 through prompt-100", "excluded_from_loss": ["prompt-004"]},
    "schedule": {"epochs": EPOCHS, "steps": TOTAL_STEPS, "checkpoints": CHECKPOINTS, "lr": LR, "max_new_tokens": MAX_NEW_TOKENS, "seed": SEED},
    "diversity": {
        "id_pattern": "audience, deck_title, summary, s#_h#, s#_g#_p# on both splits",
        "dev_type_combos_absent_from_train": [],
    },
    "controls": controls,
    "fresh": fresh_result,
    "v6_continuation": continued_result,
}
(OUT / "report.json").write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
print("selected", fresh_result["selected_step"], continued_result["selected_step"], flush=True)
