/**
 * Slide-level design prototype for prompt-004.
 * Content strings are copied from the brief. A plan only chooses theme,
 * density, layout, variant, emphasis, and which content ids to place.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

const content = {
  deck_title: { heading: "Transformers: Attention, Tokens, and Why Context Length Matters" },
  summary: { text: "Attention lets every token access every other token, which makes transformers powerful for long-context understanding but causes memory and compute to grow quickly with context length, defining the central trade-off of modern sequence modeling." },
  audience: { heading: "Operators" },
  tokens_title: { heading: "Tokens: The Atomic Units of Transformer Input" },
  tok1: { text: "Transformers process text as tokens rather than individual characters." },
  tok2: { text: "Character-level input would make the context much bigger, and scaling with context grows quadratically, which can bloat the network quickly." },
  tok3: { text: "Context can span thousands of tokens, meaning a single training example can yield thousands of training signals in one run." },
  att_title: { heading: "Attention: All-Pairs Token Interactions" },
  att1: { text: "Attention computes pairwise interactions between all tokens in the sequence." },
  att2: { text: "Every token can directly influence every other token in a single forward pass, giving the model a rich memory surface over previous tokens." },
  att3: { text: "For each layer and each attention head, a matrix of attention weights must be stored, with one entry per token pair." },
  att4: { text: "This all-pairs structure is what makes attention powerful, and it is also what makes scaling to long sequences expensive." },
  cost_title: { heading: "The Cost of Attention: Quadratic Growth and the KV Cache" },
  quad_title: { heading: "The Quadratic Cost of Attention" },
  quad1: { text: "The attention mechanism exhibits quadratic complexity in both memory footprint and computation time." },
  quad2: { text: "As the sequence becomes longer, the number of token-to-token interactions grows quickly." },
  quad3: { text: "The matrix of attention scores is determined by the lengths of the input sequences and can grow arbitrarily large." },
  kv_title: { heading: "KV Cache: The Memory Bill at Serving Time" },
  kv1: { text: "During generation, the model stores key and value representations in the KV cache so previous states can be reused." },
  kv2: { text: "This makes long-context inference memory-intensive, especially when serving many users or processing very long documents." },
  kv_stat: { heading: "KV cache", value: "3TB", text: "Reference point: attention KV states have a 3TB memory footprint for a 500B model with batch size 512 and context length 2048 (Pope et al., 2023)." },
  dil_stat: { heading: "Dilution", value: "0.008%", text: "With uniform attention over 128K tokens, 10 relevant tokens receive only 0.008% of attention mass combined; the signal is buried in noise." },
  claude_stat: { heading: "Claude 2.1", value: "200k", text: "Reference points: Llama-2 variants 4k tokens, GPT-4 turbo 128k, Claude 2.1 200k." },
  win_title: { heading: "Context Window: Definition and Real-World Scale" },
  win1: { text: "The context window (context length) is the maximum number of tokens a transformer can process in a single forward pass; it is the amount of text the model can consider or remember at any one time." },
  win2: { text: "It is determined by the position embeddings used during training and hardware memory constraints, not by the architecture alone." },
  win4: { text: "Rule of thumb: 100k tokens is approximately 75,000 words, though this depends on the tokenizer." },
  dil_title: { heading: "Why Context Length Matters: Dilution and Failure Modes" },
  dil2: { text: "Models must learn to concentrate attention on relevant tokens, which requires seeing many examples where long-range connections matter." },
  dil3: { text: "Attention is prone to the attention sink (Xiao et al., 2023) and lost-in-the-middle (Liu et al., 2024) issues." },
  dil4: { text: "Models struggle when context length exceeds what was observed during training." },
  resp_title: { heading: "Responses: Efficient Attention and the Long-Data Argument" },
  left_heading: { heading: "Efficient Attention" },
  right_heading: { heading: "Long-Data Argument" },
  resp1: { text: "Infini-attention enables segment-level streaming computation over long sequences with a fixed local attention window." },
  resp2: { text: "Infini-Transformers solved tasks with up to 1M context length after fine-tuning on 5K-length inputs for 400 steps, with test inputs from 32K to 1M and passkeys placed at the beginning, middle, or end." },
  resp3: { text: "FLOPs-per-token analysis suggests context windows of 16-32K are manageable for current model scales, with overhead depending on hidden state dimension." },
  resp4: { text: "A competing view: the bottleneck is not quadratic attention itself but the lack of long pre-training data." },
  close_title: { heading: "Key Takeaways: The Context Trade-Off" },
  t1: { text: "Attention's all-pairs structure is simultaneously its power and its cost." },
  t2: { text: "Context length drives both computation and memory at training and serving time." },
  t3: { text: "Larger context windows enable processing longer inputs and incorporating more information into each output." },
  t4: { text: "The central trade-off: long-context capability versus memory and compute that grow quickly with sequence length." },
  node_attention: { heading: "Attention" },
  node_tokens: { heading: "Tokens" },
  node_context: { heading: "Context length" },
  node_cost: { heading: "KV cache" },
};

const table = {
  columns: ["Reference", "Context"],
  rows: [
    ["Llama-2 variants", "4k tokens"],
    ["GPT-4 turbo", "128k"],
    ["Claude 2.1", "200k"],
    ["100k tokens", "approximately 75,000 words"],
  ],
};

const plans = [
  {
    id: "lecture",
    theme: "academic",
    density: "balanced",
    slides: [
      { layout: "title", variant: "editorial", kicker: "audience", content_ids: ["deck_title", "summary"] },
      { layout: "bullets", content_ids: ["tokens_title", "tok1", "tok2", "tok3"] },
      { layout: "process", variant: "vertical", content_ids: ["att_title", "att1", "att2", "att3", "att4"] },
      { layout: "stat", content_ids: ["cost_title", "kv_stat"] },
      { layout: "bullets", content_ids: ["dil_title", "dil_stat", "dil2", "dil3", "dil4"] },
      { layout: "comparison", emphasis: "left", content_ids: ["resp_title", "left_heading", "resp1", "resp2", "right_heading", "resp3", "resp4"] },
      { layout: "closing", content_ids: ["close_title", "t1", "t2", "t3", "t4"] },
    ],
  },
  {
    id: "briefing",
    theme: "corporate_light",
    density: "compact",
    slides: [
      { layout: "title", variant: "hero", kicker: "audience", content_ids: ["deck_title", "summary"] },
      { layout: "table", content_ids: ["win_title"], table: true, footnote: "win4" },
      { layout: "cards", variant: "three", content_ids: ["cost_title", "kv_stat", "dil_stat", "claude_stat"] },
      { layout: "comparison", emphasis: "right", content_ids: ["resp_title", "left_heading", "resp1", "resp2", "right_heading", "resp4"] },
      { layout: "process", variant: "vertical", content_ids: ["close_title", "t1", "t2", "t3", "t4"] },
    ],
  },
  {
    id: "map",
    theme: "editorial",
    density: "spacious",
    slides: [
      { layout: "title", variant: "minimal", content_ids: ["deck_title", "summary"] },
      { layout: "diagram", variant: "hub", content_ids: ["att_title", "node_attention", "node_tokens", "node_context", "node_cost"] },
      { layout: "timeline", variant: "vertical", content_ids: ["cost_title", "quad1", "quad2", "kv1", "kv2"] },
      { layout: "table", content_ids: ["win_title"], table: true, footnote: "win4" },
      { layout: "closing", content_ids: ["close_title", "t1", "t2", "t4"] },
    ],
  },
];

function block(id) {
  const found = content[id];
  if (!found) throw new Error(`Unknown content id ${id}`);
  return found;
}

function asText(id) {
  const item = block(id);
  return item.text || item.heading;
}

function asHeading(id) {
  const item = block(id);
  return item.heading || item.text;
}

function resolveSlide(planSlide, index) {
  const ids = planSlide.content_ids;
  const slide = {
    id: `s${index + 1}`,
    layout: planSlide.layout,
  };
  if (planSlide.variant) slide.variant = planSlide.variant;
  if (planSlide.emphasis) slide.emphasis = planSlide.emphasis;
  const titleId = ids[0];
  const rest = ids.slice(1);
  if (planSlide.layout === "title") {
    slide.title = asHeading(titleId);
    if (planSlide.kicker) slide.kicker = asHeading(planSlide.kicker);
    if (rest[0]) slide.subtitle = asText(rest[0]);
  } else if (planSlide.layout === "bullets" || planSlide.layout === "closing") {
    slide.title = asHeading(titleId);
    slide.points = rest.map(asText);
  } else if (planSlide.layout === "stat" || planSlide.layout === "cards") {
    slide.title = asHeading(titleId);
    slide.cards = rest.map((id) => {
      const item = block(id);
      return { heading: item.heading, value: item.value, body: item.text };
    });
  } else if (planSlide.layout === "process" || planSlide.layout === "timeline") {
    slide.title = asHeading(titleId);
    slide.steps = rest.map((id) => {
      const item = block(id);
      return item.heading && item.text ? { label: item.heading, detail: item.text } : { label: item.text || item.heading };
    });
  } else if (planSlide.layout === "comparison") {
    slide.title = asHeading(titleId);
    const rightAt = rest.findIndex((id) => id === "right_heading");
    const leftIds = rest.slice(1, rightAt);
    const rightIds = rest.slice(rightAt + 1);
    slide.left = { heading: asHeading(rest[0]), points: leftIds.map(asText) };
    slide.right = { heading: asHeading(rest[rightAt]), points: rightIds.map(asText) };
  } else if (planSlide.layout === "table") {
    slide.title = asHeading(titleId);
    slide.columns = table.columns;
    slide.rows = table.rows;
    if (planSlide.footnote) slide.footnote = asText(planSlide.footnote);
  } else if (planSlide.layout === "diagram") {
    slide.title = asHeading(titleId);
    slide.nodes = rest.map((id, nodeIndex) => ({
      id: `n${nodeIndex + 1}`,
      label: asHeading(id),
      role: nodeIndex === 0 ? "root" : "secondary",
    }));
  } else {
    throw new Error(`No resolver for ${planSlide.layout}`);
  }
  return slide;
}

function resolvePlan(plan) {
  return {
    schema_version: "1.0.0",
    title: asHeading("deck_title"),
    aspect_ratio: "16:9",
    theme: plan.theme,
    style: { density: plan.density },
    content,
    slides: plan.slides.map(resolveSlide),
  };
}

const brief = readFileSync(resolve(root, "../../../../nela-sdk/python/dataset/prompts/prompt-004"), "utf8");
const visibleKeys = new Set(["title", "subtitle", "kicker", "points", "heading", "body", "value", "label", "detail", "footnote", "columns", "rows"]);

function walk(value, path, key, unknown) {
  if (typeof value === "string") {
    if (visibleKeys.has(key) && !brief.includes(value)) unknown.push(`${path}: ${value}`);
    return;
  }
  if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`, key, unknown));
  else if (value && typeof value === "object") {
    for (const [childKey, item] of Object.entries(value)) {
      if (childKey === "content") continue;
      walk(item, `${path}.${childKey}`, childKey, unknown);
    }
  }
}

const out = resolve(root, "out");
mkdirSync(out, { recursive: true });
const unknown = [];
for (const plan of plans) {
  const deck = resolvePlan(plan);
  walk(deck, plan.id, "", unknown);
  writeFileSync(resolve(out, `${plan.id}.json`), JSON.stringify(deck));
  writeFileSync(resolve(out, `${plan.id}.plan.json`), JSON.stringify({ id: plan.id, theme: plan.theme, density: plan.density, slides: plan.slides }, null, 2));
}
if (unknown.length) {
  console.error(unknown.join("\n"));
  throw new Error("Resolved deck contains a string that is not in the brief content.");
}
console.log(plans.map((plan) => plan.id).join(" "));
