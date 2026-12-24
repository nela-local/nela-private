/**
 * Small supervised set. Each plan chooses theme, density, layout, and content ids.
 * Sentences stay in the catalog and must appear in the brief. The hub layout is not used.
 * prompt-004 is held out of the training rows.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const briefs = resolve(root, "../../../../nela-sdk/python/dataset/prompts");

const bundles = [
  {
    id: "prompt-001",
    train: true,
    purpose: "Explain how retrieval-augmented generation works and where teams use it",
    content: {
      deck_title: { heading: "Retrieval-Augmented Generation (RAG): How It Works and Where Teams Use It" },
      summary: { text: "RAG enhances large language models by retrieving relevant, up-to-date information from trusted external sources at query time, producing more accurate and grounded answers without retraining the model." },
      audience: { heading: "Students" },
      pipe_title: { heading: "How RAG Works: The Pipeline" },
      p1: { text: "RAG pipelines typically involve four steps: document preparation and chunking, vector indexing, retrieval, and prompt augmentation (Databricks)." },
      p2: { text: "When a user submits a query, the retrieval model uses a vector database to identify and retrieve semantically similar documents or sources (Databricks)." },
      p3: { text: "The query is converted into a numeric format called an embedding or vector so machines can read it; LLMs are enhanced with embedding and reranking models, storing knowledge in a vector database for precise query retrieval (NVIDIA)." },
      p4: { text: "The retrieved information is combined with the original user query and sent to the generative model, which uses the new knowledge plus its training data to create better responses (AWS)." },
      use_title: { heading: "Where Teams Use RAG" },
      use_note: { text: "In business settings, RAG enhances customer support, market analysis, and knowledge management, helping teams work more efficiently and make informed choices backed by accurate data (Meilisearch)." },
      benefit_title: { heading: "Why Teams Choose RAG: Benefits and Takeaways" },
      b1: { text: "RAG offers access to fresh information, making grounded generation more accurate, up-to-date, and relevant (Google Cloud)." },
      b2: { text: "It is faster and less expensive than retraining a model with additional datasets, and lets users hot-swap new sources on the fly (NVIDIA)." },
      b3: { text: "Developers can control and change the LLM's information sources, restrict sensitive information retrieval to different authorization levels, and troubleshoot when the LLM references incorrect sources (AWS)." },
      b4: { text: "RAG is a scalable and cost-effective solution for building LLM applications in domains like customer support, knowledge bases, and internal search (Databricks)." },
    },
    tables: {
      uses: {
        columns: ["Teams", "Use"],
        rows: [
          ["customer support", "market analysis"],
          ["Banks", "AML and KYC regulations"],
          ["Aviation", "maintenance manuals"],
          ["legal teams", "contract intelligence"],
          ["Retail", "inventory planning"],
          ["Finance", "report generation"],
        ],
      },
      pipeline: {
        columns: ["Pipeline", "Work"],
        rows: [
          ["document preparation and chunking", "vector indexing"],
          ["retrieval", "prompt augmentation"],
        ],
      },
    },
    plans: [
      {
        id: "briefing",
        theme: "corporate_light",
        density: "compact",
        slides: [
          { layout: "title", variant: "hero", kicker: "audience", content_ids: ["deck_title", "summary"] },
          { layout: "table", table: "uses", footnote: "use_note", content_ids: ["use_title"] },
          { layout: "process", variant: "vertical", content_ids: ["benefit_title", "b1", "b2", "b3", "b4"] },
        ],
      },
      {
        id: "lecture",
        theme: "academic",
        density: "balanced",
        slides: [
          { layout: "title", variant: "editorial", kicker: "audience", content_ids: ["deck_title", "summary"] },
          { layout: "process", variant: "vertical", content_ids: ["pipe_title", "p1", "p2", "p3", "p4"] },
          { layout: "table", table: "pipeline", content_ids: ["pipe_title"] },
        ],
      },
    ],
  },
  {
    id: "prompt-006",
    train: true,
    purpose: "Explain how recommendation systems convert clicks into ranked results",
    content: {
      deck_title: { heading: "From Clicks to Ranked Results: How Recommendation Systems Work" },
      summary: { text: "Recommendation systems turn raw clicks into relevance scores that decide what users see first — and sustained ranking quality depends on the right data, the right models, and honest measurement." },
      audience: { heading: "Business professionals" },
      algo_title: { heading: "How Algorithms Turn Signals into Rankings" },
      algo_note: { text: "Collaborative filtering, matrix factorization, and Bayesian Personalized Ranking have been applied to generate ranked recommendation items for customers" },
      arch_title: { heading: "From Click to Rank: A Working Loop" },
      a1: { text: "React presentation layer for search and results" },
      a2: { text: "Express.js application layer for API and personalization logic" },
      a3: { text: "Elasticsearch data layer for storage and search" },
      measure_title: { heading: "Measuring What Matters" },
      m1: { text: "Offline evaluation speeds iteration, but historic logs reflect the old system's exposure: items never shown cannot collect clicks, and popularity can reinforce itself" },
      m2: { text: "Use time-based validation, inspect coverage and segments, and preserve a simple baseline" },
      m3: { text: "Online tests need a stable unit, exposure event, attribution rule, sample plan, guardrails, and decision threshold" },
      m4: { text: "A click increase can coincide with lower margin, more returns, worse discovery, or concentrated exposure — scorecards should reflect real product tradeoffs" },
      sys_title: { heading: "System vs. Engine" },
    },
    tables: {
      algorithms: {
        columns: ["Algorithm", "Signal"],
        rows: [
          ["Content-based filtering", "item attributes and user preferences"],
          ["Hybrid models", "behavioral and attribute signals"],
          ["Collaborative filtering", "ranked recommendation items"],
          ["Graph-Based Ranking", "indirect relationship"],
        ],
      },
      system: {
        columns: ["System", "Engine"],
        rows: [
          ["modeling logic and ranking methodology", "deployed software"],
          ["multiple recommendation algorithms", "single architecture"],
        ],
      },
    },
    plans: [
      {
        id: "briefing",
        theme: "corporate_light",
        density: "compact",
        slides: [
          { layout: "title", variant: "hero", kicker: "audience", content_ids: ["deck_title", "summary"] },
          { layout: "table", table: "algorithms", footnote: "algo_note", content_ids: ["algo_title"] },
          { layout: "process", variant: "vertical", content_ids: ["arch_title", "a1", "a2", "a3"] },
        ],
      },
      {
        id: "lecture",
        theme: "academic",
        density: "balanced",
        slides: [
          { layout: "title", variant: "editorial", kicker: "audience", content_ids: ["deck_title", "summary"] },
          { layout: "process", variant: "vertical", content_ids: ["measure_title", "m1", "m2", "m3", "m4"] },
          { layout: "table", table: "system", content_ids: ["sys_title"] },
        ],
      },
    ],
  },
  {
    id: "prompt-004",
    train: false,
    purpose: "Explain attention, tokens, and why context length matters",
    content: {
      deck_title: { heading: "Transformers: Attention, Tokens, and Why Context Length Matters" },
      summary: { text: "Attention lets every token access every other token, which makes transformers powerful for long-context understanding but causes memory and compute to grow quickly with context length, defining the central trade-off of modern sequence modeling." },
      audience: { heading: "Operators" },
      att_title: { heading: "Attention: All-Pairs Token Interactions" },
      att1: { text: "Attention computes pairwise interactions between all tokens in the sequence." },
      att2: { text: "Every token can directly influence every other token in a single forward pass, giving the model a rich memory surface over previous tokens." },
      att3: { text: "For each layer and each attention head, a matrix of attention weights must be stored, with one entry per token pair." },
      att4: { text: "This all-pairs structure is what makes attention powerful, and it is also what makes scaling to long sequences expensive." },
      cost_title: { heading: "The Cost of Attention: Quadratic Growth and the KV Cache" },
      kv_stat: { heading: "KV cache", value: "3TB", text: "Reference point: attention KV states have a 3TB memory footprint for a 500B model with batch size 512 and context length 2048 (Pope et al., 2023)." },
      win_title: { heading: "Context Window: Definition and Real-World Scale" },
      win4: { text: "Rule of thumb: 100k tokens is approximately 75,000 words, though this depends on the tokenizer." },
      close_title: { heading: "Key Takeaways: The Context Trade-Off" },
      t1: { text: "Attention's all-pairs structure is simultaneously its power and its cost." },
      t2: { text: "Context length drives both computation and memory at training and serving time." },
      t3: { text: "Larger context windows enable processing longer inputs and incorporating more information into each output." },
      t4: { text: "The central trade-off: long-context capability versus memory and compute that grow quickly with sequence length." },
    },
    tables: {
      windows: {
        columns: ["Reference", "Context"],
        rows: [
          ["Llama-2 variants", "4k tokens"],
          ["GPT-4 turbo", "128k"],
          ["Claude 2.1", "200k"],
          ["100k tokens", "approximately 75,000 words"],
        ],
      },
    },
    plans: [
      {
        id: "briefing",
        theme: "corporate_light",
        density: "compact",
        slides: [
          { layout: "title", variant: "hero", kicker: "audience", content_ids: ["deck_title", "summary"] },
          { layout: "table", table: "windows", footnote: "win4", content_ids: ["win_title"] },
          { layout: "stat", content_ids: ["cost_title", "kv_stat"] },
          { layout: "process", variant: "vertical", content_ids: ["att_title", "att1", "att2", "att3", "att4"] },
        ],
      },
      {
        id: "lecture",
        theme: "academic",
        density: "balanced",
        slides: [
          { layout: "title", variant: "editorial", kicker: "audience", content_ids: ["deck_title", "summary"] },
          { layout: "process", variant: "vertical", content_ids: ["close_title", "t1", "t2", "t3", "t4"] },
          { layout: "stat", content_ids: ["cost_title", "kv_stat"] },
          { layout: "table", table: "windows", footnote: "win4", content_ids: ["win_title"] },
        ],
      },
    ],
  },
];

function planPrompt(bundle) {
  const catalog = { content: bundle.content, tables: bundle.tables };
  return (
    "Choose a slide plan. Reply with one JSON object and no other text.\n" +
    "Use only ids from the catalog. Do not write the sentences yourself.\n" +
    "The object has theme, density, and slides.\n" +
    "theme is corporate_light or academic. density is compact or balanced.\n" +
    "Each slide has layout and content_ids.\n" +
    "Allowed layouts are title, table, process, and stat.\n" +
    "A title slide may set variant to hero or editorial, and kicker to an id.\n" +
    "A process slide sets variant to vertical.\n" +
    "A table slide sets table to a table name and may set footnote to an id.\n" +
    "A stat slide uses a content id that has a value.\n" +
    "Do not use a hub diagram.\n\n" +
    `Purpose: ${bundle.purpose}\n` +
    `Catalog:\n${JSON.stringify(catalog)}`
  );
}

function planTarget(plan) {
  return JSON.stringify({ theme: plan.theme, density: plan.density, slides: plan.slides });
}

function block(content, id) {
  const found = content[id];
  if (!found) throw new Error(`Unknown content id ${id}`);
  return found;
}

function asText(content, id) {
  const item = block(content, id);
  return item.text || item.heading;
}

function asHeading(content, id) {
  const item = block(content, id);
  return item.heading || item.text;
}

function resolveSlide(content, tables, planSlide, index) {
  const ids = planSlide.content_ids;
  const slide = { id: `s${index + 1}`, layout: planSlide.layout };
  if (planSlide.variant) slide.variant = planSlide.variant;
  if (planSlide.emphasis) slide.emphasis = planSlide.emphasis;
  const titleId = ids[0];
  const rest = ids.slice(1);
  if (planSlide.layout === "title") {
    slide.title = asHeading(content, titleId);
    if (planSlide.kicker) slide.kicker = asHeading(content, planSlide.kicker);
    if (rest[0]) slide.subtitle = asText(content, rest[0]);
  } else if (planSlide.layout === "stat") {
    slide.title = asHeading(content, titleId);
    slide.cards = rest.map((id) => {
      const item = block(content, id);
      return { heading: item.heading, value: item.value, body: item.text };
    });
  } else if (planSlide.layout === "process") {
    slide.title = asHeading(content, titleId);
    slide.steps = rest.map((id) => {
      const item = block(content, id);
      return item.heading && item.text ? { label: item.heading, detail: item.text } : { label: item.text || item.heading };
    });
  } else if (planSlide.layout === "table") {
    const spec = tables[planSlide.table];
    if (!spec) throw new Error(`Unknown table ${planSlide.table}`);
    slide.title = asHeading(content, titleId);
    slide.columns = spec.columns;
    slide.rows = spec.rows;
    if (planSlide.footnote) slide.footnote = asText(content, planSlide.footnote);
  } else {
    throw new Error(`Layout is not in this supervised set: ${planSlide.layout}`);
  }
  return slide;
}

function resolvePlan(bundle, plan) {
  return {
    schema_version: "1.0.0",
    title: asHeading(bundle.content, "deck_title"),
    aspect_ratio: "16:9",
    theme: plan.theme,
    style: { density: plan.density },
    slides: plan.slides.map((slide, index) => resolveSlide(bundle.content, bundle.tables, slide, index)),
  };
}

const visibleKeys = new Set(["title", "subtitle", "kicker", "points", "heading", "body", "value", "label", "detail", "footnote", "columns", "rows"]);

function walk(brief, value, path, key, unknown) {
  if (typeof value === "string") {
    if (visibleKeys.has(key) && !brief.includes(value)) unknown.push(`${path}: ${value}`);
    return;
  }
  if (Array.isArray(value)) value.forEach((item, index) => walk(brief, item, `${path}[${index}]`, key, unknown));
  else if (value && typeof value === "object") {
    for (const [childKey, item] of Object.entries(value)) walk(brief, item, `${path}.${childKey}`, childKey, unknown);
  }
}

const generatedPlan = process.argv[2];
if (generatedPlan) {
  const bundle = bundles.find((item) => item.id === "prompt-004");
  const brief = readFileSync(resolve(briefs, bundle.id), "utf8");
  const plan = JSON.parse(readFileSync(generatedPlan, "utf8"));
  plan.id = "generated";
  const deck = resolvePlan(bundle, plan);
  const heldUnknown = [];
  walk(brief, deck, "generated", "", heldUnknown);
  if (heldUnknown.length) {
    console.error(heldUnknown.join("\n"));
    process.exit(2);
  }
  const dest = resolve(root, "supervised/prompt-004/generated.json");
  writeFileSync(dest, JSON.stringify(deck));
  console.log("generated", deck.slides.length);
  process.exit(0);
}

const out = resolve(root, "supervised");
mkdirSync(out, { recursive: true });
const unknown = [];
const rows = [];
for (const bundle of bundles) {
  const brief = readFileSync(resolve(briefs, bundle.id), "utf8");
  const prompt = planPrompt(bundle);
  for (const plan of bundle.plans) {
    const deck = resolvePlan(bundle, plan);
    walk(brief, deck, `${bundle.id}/${plan.id}`, "", unknown);
    const dir = resolve(out, bundle.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, `${plan.id}.json`), JSON.stringify(deck));
    writeFileSync(resolve(dir, `${plan.id}.plan.json`), planTarget(plan));
    rows.push({
      sample_id: bundle.id,
      plan_id: plan.id,
      train: bundle.train,
      messages: [
        { role: "user", content: prompt },
        { role: "assistant", content: planTarget(plan) },
      ],
    });
  }
  writeFileSync(resolve(out, `${bundle.id}.prompt.txt`), prompt);
}
if (unknown.length) {
  console.error(unknown.join("\n"));
  throw new Error("A resolved string is not in the brief.");
}
writeFileSync(resolve(out, "rows.json"), JSON.stringify(rows));
console.log(rows.map((row) => `${row.sample_id}:${row.plan_id}:${row.train ? "train" : "holdout"}`).join(" "));
