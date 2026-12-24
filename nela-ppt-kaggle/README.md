# NELA Phase I validator for Kaggle

The authoritative compiler stays in `nela/presentation-compiler`. This folder is the Python bridge and the Phase I supervised-training set. It does not reimplement the schema, and this phase does not run GRPO.

## What the compiler already was

`DeckSpec` and `SlideSpec` live in `src/types.ts`. Structural checks live in `validateDeckSpec`. Themes, assets, and chart datasets are the same modules the PPTX compiler uses. The CLI is `node dist/src/cli.js`. Validation does not need Tauri, a browser, or the React app. `pptxgenjs` is only loaded when a later Phase II call compiles a PPTX.

Strict scoring goes through `dist/src/worker.js`. That process loads once and reads one JSON request per line. It does not repair aliases, fill missing ids, or extract JSON from markdown.

## Kaggle

The signed-in Kaggle dataset is `kalasapuraamogh/nela-dataset-rl` (“NELA Dataset RL”). It has presentation briefs, HTML references, and older PPTX files. It does not already contain DeckSpec targets. `training/build_sft_targets.py` copies each brief’s slide title, layout, and bullets into canonical DeckSpec JSON and keeps the pair only when the strict compiler validator accepts it. HTML is not turned into a target.

## Commands

```bash
cd nela/presentation-compiler && npm test
cd nela/nela-ppt-kaggle && python3 -m unittest python.tests.test_validator
python3 training/phase1_sft.py --dry-run --compiler ../presentation-compiler --output /tmp/nela-phase1-sft
bash scripts/package_kaggle.sh
```

On Kaggle, point `--compiler` at the uploaded bundle’s `compiler` directory and `--dataset` at `/kaggle/input/<nela-rl-dataset>`.

## Phase I training

`training/phase1_sft.py` writes compiler-valid prompt/JSON pairs, then runs LoRA SFT with TRL `SFTTrainer` when a CUDA GPU is available. `training/phase1_grpo.py` only forwards to that script. The reward function is for scoring generations after training. It does not update weights in this phase.

Qwen3.5-0.8B is a hybrid DeltaNet model. The LoRA target list is the attention projections, and it still needs to be checked against `named_modules()` on the Kaggle GPU before a long run.

## Reward

| Component | Weight |
| --- | ---: |
| Strict JSON | 0.15 |
| Schema | 0.30 |
| Semantic | 0.25 |
| Completeness | 0.20 |
| Constraints | 0.10 |

If the schema is invalid, the total is capped at 0.15. Fenced or truncated text scores 0. A valid local-AI deck scores 1.0. Infrastructure failures raise `InfrastructureError` and are not turned into a zero candidate reward.

TRL 0.29 calls `reward(prompts, completions, completion_ids=None, trainer_state=None, **dataset_columns)`. `NelaJsonReward.trl_reward` matches that. Completions may be strings or one assistant message.

## Phase II

`validator.compile(text, output_dir, generate_pptx=True, generate_preview=True)` calls the same compiler. The Phase I reward does not call it.

## Not run here

GPU SFT was not executed in this environment. There is no CUDA GPU here. A 99% first-pass generation rate has not been measured.
