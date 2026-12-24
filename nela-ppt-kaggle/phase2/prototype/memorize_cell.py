import json, shutil
from pathlib import Path
import torch
from plan_check import score_text

OUT = Path("/kaggle/working/nela-plan-memorize")
if OUT.exists():
    shutil.rmtree(OUT)
OUT.mkdir(parents=True)
COMPILE = OUT / "compile"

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
    hf_error = None
    hf_supervised = None
    hf_matches_manual = None
    try:
        encoded = tokenizer.apply_chat_template(messages, tokenize=True, return_dict=True, return_assistant_tokens_mask=True, add_generation_prompt=False)
        mask = encoded["assistant_masks"]
        if hasattr(mask, "shape") and len(mask.shape) == 2:
            mask = mask[0]
        hf_supervised = int(sum(int(item) for item in mask))
        if prefix and len(mask) == len(full):
            manual = [0] * prompt_len + [1] * (len(full) - prompt_len)
            hf_matches_manual = list(int(item) for item in mask) == manual
    except Exception as exc:
        hf_error = type(exc).__name__ + ": " + str(exc)[:400]
    eos_id = tokenizer.eos_token_id
    return {
        "sample_id": row["sample_id"],
        "plan_id": row["plan_id"],
        "full_tokens": int(full.shape[-1]),
        "prompt_tokens": prompt_len,
        "prompt_is_prefix": prefix,
        "supervised_tokens": int(supervised.shape[-1]) if prefix else 0,
        "eos_token_id": eos_id,
        "supervised_last_id": int(supervised[-1]) if prefix and supervised.numel() else None,
        "supervised_ends_with_eos": bool(prefix and supervised.numel() and int(supervised[-1]) == eos_id),
        "supervised_ends_with_im_end": bool(prefix and "<|im_end|>" in decoded),
        "supervised_contains_target": bool(prefix and target in tokenizer.decode(supervised, skip_special_tokens=True)),
        "supervised_tail": decoded[-180:],
        "prompt_tail": tokenizer.decode(prompt[-40:], skip_special_tokens=False),
        "hf_assistant_mask_tokens": hf_supervised,
        "hf_mask_matches_prompt_split": hf_matches_manual,
        "hf_mask_error": hf_error,
    }

def generate_texts(model, rows):
    was_training = model.training
    model.eval()
    model.gradient_checkpointing_disable()
    model.config.use_cache = True
    texts = []
    for row in rows:
        encoded = tokenizer.apply_chat_template([row["messages"][0]], add_generation_prompt=True, return_tensors="pt", return_dict=True)
        encoded = {key: value.to(model.device) for key, value in encoded.items() if torch.is_tensor(value)}
        prompt_len = encoded["input_ids"].shape[-1]
        with torch.no_grad():
            output = model.generate(**encoded, max_new_tokens=512, do_sample=False)
        texts.append(tokenizer.decode(output[0][prompt_len:], skip_special_tokens=True))
    model.config.use_cache = False
    if was_training:
        model.gradient_checkpointing_enable()
        model.train()
    return texts

def score_rows(name, texts, rows, step):
    scored = []
    for index, (row, text) in enumerate(zip(rows, texts)):
        item = score_text(text, row["messages"][0]["content"], row["messages"][1]["content"], CLI, COMPILE / f"{name}-{step}-{index}")
        item["sample_id"] = row["sample_id"]
        item["plan_id"] = row["plan_id"]
        item["text"] = text
        scored.append(item)
    summary = {key: sum(int(item[key]) for item in scored) for key in ("parse", "schema", "ids_resolve", "no_legacy", "compiler", "exact")}
    summary["n"] = len(scored)
    print(name, "step", step, summary, flush=True)
    return {"name": name, "step": step, "summary": summary, "rows": scored}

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

mask_report = [inspect_example(row) for row in TRAIN_ROWS]
(OUT / "mask.json").write_text(json.dumps(mask_report, indent=2), encoding="utf-8")
print(json.dumps(mask_report, indent=2)[:4000], flush=True)
if not all(item["prompt_is_prefix"] and item["supervised_contains_target"] and item["supervised_ends_with_im_end"] for item in mask_report):
    raise SystemExit("Train and inference serialization do not match. No weight update.")
print("assistant mask from the chat template is empty because the template has no generation span. Training uses the prompt-prefix split instead.", flush=True)

comparisons = []
base_texts = generate_texts(base, TRAIN_ROWS)
comparisons.append(score_rows("base", base_texts, TRAIN_ROWS, 0))

v6_model = PeftModel.from_pretrained(base, V6_PATH, is_trainable=False)
v6_texts = generate_texts(v6_model, TRAIN_ROWS)
comparisons.append(score_rows("v6", v6_texts, TRAIN_ROWS, 0))
del v6_model
torch.cuda.empty_cache()

if STEP12_PATH is None:
    trainable = PeftModel.from_pretrained(base, V6_PATH, is_trainable=True)
    init_name = "v6"
else:
    trainable = PeftModel.from_pretrained(base, STEP12_PATH, is_trainable=True)
    init_name = "twelve_step"
    step_texts = generate_texts(trainable, TRAIN_ROWS)
    comparisons.append(score_rows("twelve_step", step_texts, TRAIN_ROWS, 0))
if hasattr(trainable, "enable_input_require_grads"):
    trainable.enable_input_require_grads()
trainable.gradient_checkpointing_enable()
trainable.train()

probe_loss = train_batch(trainable, TRAIN_ROWS[0])
probe_loss.backward()
grad_norms = []
for name, param in trainable.named_parameters():
    if param.requires_grad and "lora_" in name:
        grad_norms.append(None if param.grad is None else float(param.grad.detach().float().norm()))
trainable.zero_grad(set_to_none=True)
gradient_report = {
    "lora_tensors": len(grad_norms),
    "with_gradient": sum(item is not None for item in grad_norms),
    "nonzero": sum(item is not None and item > 0 for item in grad_norms),
    "max_norm": max((item or 0) for item in grad_norms) if grad_norms else 0,
}
print("gradients", gradient_report, flush=True)
if gradient_report["nonzero"] == 0:
    raise SystemExit("LoRA parameters received no gradient.")

optimizer = torch.optim.AdamW((param for param in trainable.parameters() if param.requires_grad), lr=5e-5, weight_decay=0)
scaler = torch.amp.GradScaler("cuda")
history = []
best_exact = -1
stall = 0
stopped = "max_steps"
step = 0
for step in range(1, 201):
    optimizer.zero_grad(set_to_none=True)
    loss = train_batch(trainable, TRAIN_ROWS[(step - 1) % 4])
    scaler.scale(loss).backward()
    scaler.step(optimizer)
    scaler.update()
    history.append(float(loss.detach()))
    if step % 20 != 0:
        continue
    texts = generate_texts(trainable, TRAIN_ROWS)
    scored = score_rows(init_name, texts, TRAIN_ROWS, step)
    scored["loss"] = history[-1]
    comparisons.append(scored)
    exact = scored["summary"]["exact"]
    passed = all(scored["summary"][key] == 4 for key in ("parse", "schema", "ids_resolve", "no_legacy", "compiler", "exact"))
    stall = stall + 1 if exact <= best_exact else 0
    best_exact = max(best_exact, exact)
    report = {"init": init_name, "mask": mask_report, "gradients": gradient_report, "comparisons": comparisons, "losses": history, "stopped": stopped}
    (OUT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    if passed:
        stopped = "memorized"
        break
    if step >= 40 and stall >= 3:
        stopped = "plateau"
        break
else:
    stopped = "max_steps"

unseen_texts = generate_texts(trainable, UNSEEN_ROWS)
unseen_score = score_rows(init_name + "-unseen", unseen_texts, UNSEEN_ROWS, step)
report = {"init": init_name, "mask": mask_report, "gradients": gradient_report, "comparisons": comparisons, "unseen": unseen_score, "losses": history, "stopped": stopped, "steps": step}
(OUT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
trainable.save_pretrained(OUT / "adapter")
print("stopped", stopped, "steps", step, flush=True)
