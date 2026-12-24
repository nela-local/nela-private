/**
 * Native OpenAI tools[] loop for NELA Cloud.
 * Executes web_search and MCP artifact tools on the desktop, then continues
 * the conversation with role:"tool" messages.
 */

import { Api } from "../../api";
import type {
  ChatContextMessage,
  CloudChatMessage,
  CloudFileParserPlugin,
  CloudToolCall,
  CloudToolDefinition,
  FileAnnotation,
  WebSearchResult,
  ArtifactResult,
} from "../../types";
import {
  canAttemptCloud,
  formatCloudFallbackNotice,
  streamChatByMode,
  willRouteToCloud,
} from "./cloudOrLocalStream";
import { cloudQualityModeForIntelligence } from "../intelligenceModes";
import { buildCloudChatTools } from "./cloudTools";
import { isTallyBooksOnlyActive } from "../../stores/tallyStore";
import { companyFileForPrompt } from "../tallyBooksRead";
import { groundWebSearchQuery } from "./followUpSearchQuery";
import { mergeWebSearchResults, runWebSearchToolLoop } from "./webSearchToolLoop";
import { normalizeWebToolDepth, runWebSearchWithDepth } from "./webSearchDepth";
import { knowledgeBaseToSearchResult, fileUrlToPath, isLocalFileHitUrl } from "./fileSearchCitations";
import {
  executeTallyDaybook,
  executeTallyExportExcel,
  executeTallyListLedgers,
  executeTallyLiveDashboard,
  executeTallyOutstanding,
  executeTallySales,
  executeTallySalesProjection,
  executeTallyCashBank,
  executeTallyTrialBalance,
  executeTallyBalanceSheet,
  executeTallyProfitAndLoss,
} from "./tallyTools";
import { executeAskFollowUp, type AskFollowUpArgs } from "./askFollowUp";
import { executeGmailSend } from "./gmailSend";
import { executeGmailRead } from "./gmailRead";
import { executeTelegramSend } from "./telegramSend";
import { executeTelegramRead } from "./telegramRead";
import {
  executeDriveGet,
  executeDriveListRecent,
  executeDriveSearch,
} from "./driveTools";
import type { GenerationOptions } from "./types";
import {
  MAX_ARTIFACT_WEB_RESEARCH_ROUNDS,
  MAX_WEB_SEARCH_TOOL_ROUNDS,
} from "./webSearchLimits";
import { useModelStore } from "../../stores/modelStore";
import { useCloudStore } from "../../stores/cloudStore";
import {
  ArtifactChartPool,
  embedPoolChartsInHtml,
  type ChartPoolEntry,
} from "../artifactChartPool";
import { normalizeSpreadsheetPlan, wantsSpreadsheetColorCoding } from "../spreadsheetPlan";
import {
  ARTIFACT_CREATING_TOOLS,
  isPrivateMode,
} from "../cloudPresentationMode";
import { COPY } from "../copy";
import { currentQuarter } from "../nelaSystemPrompt";
import { beginAskFollowUpTurn } from "../../stores/followUpStore";
import { looksLikeEmailRequest } from "./gmailConnectIntent";
import { materializeHtmlAsPptxArtifact } from "../artifactDownload";
import {
  deckSlideIndexFromHtml,
  editExistingPresentation,
} from "./editPresentation";
import type { DeckOp } from "./deckTransforms";
import { looksLikeTelegramRequest } from "./telegramConnectIntent";
import { useGmailConnectPromptStore } from "../../stores/gmailConnectPromptStore";
import { useTelegramConnectPromptStore } from "../../stores/telegramConnectPromptStore";
import { looksLikeDriveRequest } from "./driveConnectIntent";
import { useDriveConnectPromptStore } from "../../stores/driveConnectPromptStore";
import {
  extractQueriesFromFacetDump,
  looksLikeMisplacedToolOrPlannerPayload,
  maxToolPayloadRepairs,
  toolCallRepairUserMessage,
} from "./toolCallRepair";
import {
  looksLikeCsvWorkbookDump,
  parseCsvWorkbookDump,
  spreadsheetCsvDumpRepairUserMessage,
  userAskedForSpreadsheetArtifact,
} from "./csvWorkbookDump";
import {
  presentationSkillReminder,
  spreadsheetSkillReminder,
} from "./agentSkills";

/** Vite/WebView stale-chunk failures — must not dump connector turns onto local. */
function isStaleModuleImportError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /importing a module script failed|failed to fetch dynamically imported module|error loading dynamically imported module/i.test(
    msg
  );
}

const MAX_TOOL_ROUNDS = MAX_WEB_SEARCH_TOOL_ROUNDS;
const MAX_CHART_PREP_ROUNDS = 6;
/** Extra rounds after research to build (and once fix) a requested workbook. */
const MAX_WORKBOOK_BUILD_ROUNDS = 2;
/** Local generate_html can hang on huge IPC payloads — never block the chat forever. */
const GENERATE_HTML_TIMEOUT_MS = 90_000;
const MAX_GENERATE_HTML_CHARS = 400_000;

async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `${label} timed out after ${Math.round(ms / 1000)}s. Try a smaller dashboard (fewer tables / charts).`
              )
            ),
          ms
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Normalize model tool args into an HtmlPlan-shaped payload the Rust command accepts. */
function normalizeGenerateHtmlPayload(
  args: Record<string, unknown>
): Record<string, unknown> {
  const plan: Record<string, unknown> = { ...args };

  const hasSections =
    Array.isArray(plan.sections) && (plan.sections as unknown[]).length > 0;
  if (!hasSections && Array.isArray(plan.pages)) {
    plan.sections = plan.pages;
  }
  delete plan.pages;

  if (!Array.isArray(plan.sections)) plan.sections = [];
  if (typeof plan.archetype !== "string" || !String(plan.archetype).trim()) {
    plan.archetype = "landing";
  }
  if (typeof plan.title !== "string" || !String(plan.title).trim()) {
    plan.title = "Dashboard";
  }

  if (typeof plan.html === "string" && plan.html.length > MAX_GENERATE_HTML_CHARS) {
    plan.html =
      plan.html.slice(0, MAX_GENERATE_HTML_CHARS) +
      "\n<!-- NELA: html truncated for size -->";
  }

  return plan;
}

export interface CloudNativeToolLoopOptions {
  messages: CloudChatMessage[] | ChatContextMessage[];
  webDepth: "snippets" | "full";
  /** When false, omit web_search / web_extract (file-search-only turns). Default true. */
  webEnabled?: boolean;
  /** Expose local Doc Graph `file_search` tool (Search my files / /files). */
  fileSearchEnabled?: boolean;
  /** Expose computer_goal (jev-agent Computer Use). */
  computerUseEnabled?: boolean;
  plugins?: CloudFileParserPlugin[];
  /** Include MCP spreadsheet/presentation/html tools alongside web_search. */
  includeMcpTools?: boolean;
  /** Expose host render_chart tool (HTML/PPT dashboards). */
  chartEnabled?: boolean;
  /** Shared pool when chartEnabled — caller owns the instance. */
  chartPool?: ArtifactChartPool;
  containsFileContext?: boolean;
  userConfirmedCloudContext?: boolean;
  contextSource?: string;
  modelId?: string | null;
  signal?: AbortSignal;
  disableThinking?: boolean;
  generationOptions?: GenerationOptions;
  onChunk: (chunk: string) => void;
  onThinking: (thinking: string) => void;
  /** Fired when a desktop-hosted tool starts/finishes (e.g. web search UI). */
  onToolStatus?: (status: string | null) => void;
  onArtifact?: (artifact: ArtifactResult) => void;
  /** Stable id so ask_followup is limited to once per user turn. */
  askFollowUpTurnId?: string;
  /** Absolute paths of attached .xlsx/.xls/.csv for Tally template matching. */
  attachmentSpreadsheetPaths?: string[];
};

export interface CloudNativeToolLoopResult {
  content: string;
  thinking: string;
  webSearchResult: WebSearchResult | null;
  artifacts: ArtifactResult[];
  /** OpenRouter / local model id from the last generation round. */
  model?: string;
  /** Post-request credit balance from the last cloud round. */
  creditsRemaining?: number;
  fileAnnotations?: FileAnnotation[];
}

function flattenMessageContent(content: CloudChatMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join("\n");
  }
  return content ?? "";
}

/** Host-side salvage: CSV dump in chat → real .xlsx via generate_spreadsheet path. */
async function salvageCsvWorkbookDumpToArtifact(
  content: string,
  userPrompt: string,
  opts: CloudNativeToolLoopOptions
): Promise<ArtifactResult | null> {
  const sheets = parseCsvWorkbookDump(content);
  if (sheets.length === 0) return null;
  try {
    opts.onToolStatus?.("Building spreadsheet…");
    const artifact = await Api.generateSpreadsheet(
      normalizeSpreadsheetPlan(
        {
          sheets: sheets.map((s) => ({
            name: s.name,
            headers: s.headers,
            rows: s.rows,
          })),
          output_name:
            userPrompt.slice(0, 48).replace(/[^\w\s-]+/g, "").trim() ||
            "spreadsheet",
        },
        {
          prompt: userPrompt || "spreadsheet",
          hasSourceData: false,
          ensureColorFills: wantsSpreadsheetColorCoding(userPrompt),
        }
      )
    );
    opts.onArtifact?.(artifact);
    opts.onToolStatus?.(null);
    return artifact;
  } catch (e) {
    console.warn("CSV workbook dump salvage failed:", e);
    opts.onToolStatus?.(null);
    return null;
  }
}

function toTextMessages(
  messages: Array<ChatContextMessage | CloudChatMessage>
): ChatContextMessage[] {
  return messages
    .filter(
      (m): m is ChatContextMessage | CloudChatMessage =>
        m.role === "system" || m.role === "user" || m.role === "assistant"
    )
    .map((m) => ({
      role: m.role as ChatContextMessage["role"],
      content: flattenMessageContent(m.content),
    }));
}

function toCloudMessages(
  messages: Array<ChatContextMessage | CloudChatMessage>
): CloudChatMessage[] {
  return messages.map((m) => ({
    role: m.role as CloudChatMessage["role"],
    content: m.content,
    name: (m as CloudChatMessage).name,
    tool_call_id: (m as CloudChatMessage).tool_call_id,
    tool_calls: (m as CloudChatMessage).tool_calls,
    annotations: (m as CloudChatMessage).annotations,
  }));
}

function streamCloudRound(
  messages: CloudChatMessage[],
  tools: CloudToolDefinition[],
  opts: CloudNativeToolLoopOptions,
  toolChoice: "auto" | "required" | { type: "function"; function: { name: string } } = "auto"
): Promise<{
  content: string;
  tool_calls?: CloudToolCall[];
  model?: string;
  creditsRemaining?: number;
  annotations?: FileAnnotation[];
}> {
  return new Promise((resolve, reject) => {
    let content = "";
    let settled = false;

    const settle = (fn: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onAbort);
      fn();
    };

    const onAbort = () => {
      settle(() => reject(new DOMException("Aborted", "AbortError")));
    };
    opts.signal?.addEventListener("abort", onAbort);
    if (opts.signal?.aborted) {
      onAbort();
      return;
    }

    streamChatByMode({
      messages,
      intent: "quick_chat",
      containsFileContext: opts.containsFileContext ?? false,
      userConfirmedCloudContext: opts.userConfirmedCloudContext,
      contextSource: opts.contextSource,
      plugins: opts.plugins,
      modelId: opts.modelId,
      signal: opts.signal,
      disableThinking: opts.disableThinking,
      disableLocalFallback: true,
      tools,
      tool_choice: toolChoice,
      generationOptions: opts.generationOptions,
      onChunk: (chunk) => {
        content += chunk;
        opts.onChunk(chunk);
      },
      onThinking: opts.onThinking,
      onFinish: (meta) => {
        settle(() =>
          resolve({
            content,
            tool_calls: meta?.tool_calls,
            model: meta?.model,
            creditsRemaining: meta?.creditsRemaining,
            annotations: meta?.annotations,
          })
        );
      },
      onError: (err) => settle(() => reject(err)),
    });
  });
}

/** Pull absolute local paths from recent tool/search context for computer_goal. */
function collectLocalPathsForComputerGoal(
  opts: CloudNativeToolLoopOptions,
  webSearchResult: WebSearchResult | null
): string[] {
  const pathRe =
    /(?:\/(?:home|Users|tmp|var|opt|mnt|media)[^\s"'`\]>,]+|~\/[^\s"'`\]>,]+|[A-Za-z]:\\[^\s"'`\]>,]+)/g;
  const found = new Set<string>();

  const add = (raw: string) => {
    const cleaned = raw.trim().replace(/[.,);]+$/, "");
    if (!cleaned) return;
    if (
      cleaned.startsWith("/") ||
      cleaned.startsWith("~/") ||
      /^[A-Za-z]:[\\/]/.test(cleaned)
    ) {
      found.add(cleaned);
    }
  };

  for (const hit of webSearchResult?.results ?? []) {
    if (isLocalFileHitUrl(hit.url)) {
      add(fileUrlToPath(hit.url));
    }
  }

  for (const msg of opts.messages.slice(-12)) {
    if (msg.role !== "tool" && msg.role !== "assistant") continue;
    const text = typeof msg.content === "string" ? msg.content : "";
    for (const m of text.matchAll(pathRe)) {
      add(m[0]);
    }
  }

  return [...found];
}

function enrichComputerGoalWithPaths(goal: string, paths: string[]): string {
  if (!paths.length) return goal;
  const lower = goal.toLowerCase();
  const matching = paths.filter((p) => {
    const base = p.split(/[/\\]/).pop()?.toLowerCase() ?? "";
    return Boolean(base && lower.includes(base));
  });
  const chosen = matching.length ? matching : paths;
  const missing = chosen.filter((p) => !goal.includes(p));
  if (!missing.length) return goal;
  return (
    `${goal}\n\nAbsolute path(s) from local file search (use desktop_open_path): ` +
    missing.join(", ")
  );
}

async function executeToolCall(
  call: CloudToolCall,
  opts: CloudNativeToolLoopOptions,
  webSearchResult: WebSearchResult | null
): Promise<{
  content: string;
  webSearchResult: WebSearchResult | null;
  artifact?: ArtifactResult;
}> {
  const name = call.function.name;
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
  } catch {
    return {
      content:
        `Invalid JSON arguments for ${name}. Call ${name} again with valid JSON arguments ` +
        `(for web_search include {"query":"...","depth":"snippet|full|standard|deep"}). ` +
        `Never write a research plan or JSON into the chat.`,
      webSearchResult,
    };
  }

  if (isPrivateMode() && ARTIFACT_CREATING_TOOLS.has(name)) {
    return {
      content: JSON.stringify({
        ok: false,
        reason: "private_mode",
        error: COPY.privateModeArtifactsCloudOnly,
      }),
      webSearchResult,
    };
  }

  if (name === "web_search") {
    let query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) {
      return {
        content:
          "web_search requires a query. Call web_search again with " +
          '{"query":"short keywords","depth":"snippet|full|standard|deep"}. ' +
          "Never write a research plan or JSON into the chat.",
        webSearchResult,
      };
    }
    try {
      query = await groundWebSearchQuery(query, {
        messages: toTextMessages(opts.messages),
        userText: query,
        modelId: opts.modelId,
        signal: opts.signal,
        containsFileContext: opts.containsFileContext,
        userConfirmedCloudContext: opts.userConfirmedCloudContext,
        contextSource: opts.contextSource,
      });
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") throw e;
    }
    const depth = normalizeWebToolDepth(args.depth ?? args.web_depth);
    const site =
      typeof args.site === "string" && args.site.trim()
        ? args.site.trim()
        : undefined;
    const timeRange =
      args.time_range === "day" ||
      args.time_range === "week" ||
      args.time_range === "month" ||
      args.time_range === "year"
        ? args.time_range
        : undefined;
    try {
      const result = await runWebSearchWithDepth({
        query,
        depth,
        messages: toTextMessages(opts.messages),
        modelId: opts.modelId,
        signal: opts.signal,
        containsFileContext: opts.containsFileContext,
        userConfirmedCloudContext: opts.userConfirmedCloudContext,
        contextSource: opts.contextSource,
        onToolStatus: opts.onToolStatus,
        site,
        timeRange,
      });
      const merged =
        result.results.length > 0 || result.formatted_context?.trim()
          ? mergeWebSearchResults(webSearchResult, result)
          : webSearchResult;
      const toolBody =
        result.formatted_context?.trim() ||
        (result.results.length === 0
          ? `No web results found for query: ${query}`
          : result.results
              .map((h, i) => `${i + 1}. ${h.title}\n${h.snippet}\n${h.url}`)
              .join("\n\n"));
      opts.onToolStatus?.(null);
      return { content: toolBody, webSearchResult: merged };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `web_search failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "search_knowledge_base" || name === "file_search") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) {
      return {
        content: "search_knowledge_base requires a query",
        webSearchResult,
      };
    }
    const topKRaw = args.top_k ?? args.topK;
    const topK =
      typeof topKRaw === "number" && Number.isFinite(topKRaw)
        ? Math.max(1, Math.min(50, Math.floor(topKRaw)))
        : 25;
    opts.onToolStatus?.(`Searching knowledge base for “${query}”`);
    try {
      const md = await Api.queryKnowledgeBase(query, topK);
      opts.onToolStatus?.(null);
      if (!md.trim() || md === "No relevant structural context found.") {
        return {
          content: `No local documents matched query: ${query}`,
          webSearchResult,
        };
      }
      const asSearchResult = knowledgeBaseToSearchResult(query, md);
      const merged = asSearchResult
        ? mergeWebSearchResults(webSearchResult, asSearchResult)
        : webSearchResult;
      const citeLines = (merged?.results ?? [])
        .map((h, i) =>
          isLocalFileHitUrl(h.url)
            ? `[${i + 1}] ${h.title} — ${fileUrlToPath(h.url)}`
            : null
        )
        .filter(Boolean)
        .join("\n");
      const citeHint = citeLines
        ? `Cite these local sources with inline [n] markers from this list only:\n${citeLines}\n` +
          `Place [n] after the sentence period. Do NOT paste raw file paths or add a Sources list — citations render as clickable icons in the UI.`
        : `Mention file names in prose.`;
      return {
        content:
          `Local knowledge-graph results for "${query}" (top_k=${topK}):\n\n${md}\n\n` +
          `Use these expanded sources as the primary source of truth for local-file questions. ` +
          `${citeHint} Do not claim you cannot access the user's files. ` +
          `If you need more of a specific file, call local_shell with cat/head/grep on its absolute path.`,
        webSearchResult: merged,
      };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `search_knowledge_base failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "local_shell") {
    const rawArgv = args.argv;
    const argv = Array.isArray(rawArgv)
      ? (rawArgv as unknown[])
          .filter((a): a is string => typeof a === "string")
          .map((a) => a.trim())
          .filter(Boolean)
      : [];
    if (argv.length === 0) {
      return {
        content:
          'local_shell requires argv: string[] e.g. ["cat","/abs/path/file.txt"]',
        webSearchResult,
      };
    }
    const cwd =
      typeof args.cwd === "string" && args.cwd.trim()
        ? args.cwd.trim()
        : null;
    const display = argv.join(" ");
    opts.onToolStatus?.(`Running ${display.slice(0, 80)}`);
    try {
      const result = await Api.localShellRun(argv, cwd);
      opts.onToolStatus?.(null);
      const parts: string[] = [
        `Command: ${result.command}`,
        result.ok ? "Status: ok" : `Status: failed (${result.error ?? "error"})`,
      ];
      if (result.exitCode != null) {
        parts.push(`Exit code: ${result.exitCode}`);
      }
      if (result.stdout.trim()) {
        parts.push(`stdout:\n${result.stdout}`);
      }
      if (result.stderr.trim()) {
        parts.push(`stderr:\n${result.stderr}`);
      }
      if (result.truncated) {
        parts.push("(output truncated)");
      }
      if (!result.stdout.trim() && !result.stderr.trim() && result.error) {
        parts.push(result.error);
      }
      return { content: parts.join("\n\n"), webSearchResult };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `local_shell failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "web_extract") {
    const urls = Array.isArray(args.urls)
      ? (args.urls as unknown[])
          .filter((u): u is string => typeof u === "string")
          .filter((u) => u.startsWith("http"))
          .slice(0, 5)
      : [];
    if (urls.length === 0) {
      return { content: "web_extract requires at least one URL", webSearchResult };
    }
    const extractQuery =
      typeof args.query === "string" && args.query.trim()
        ? args.query.trim()
        : undefined;
    const depth = args.depth === "advanced" ? "advanced" : "basic";
    opts.onToolStatus?.(`Reading ${urls.length} page${urls.length > 1 ? "s" : ""}`);
    try {
      const result = await Api.webExtract(urls, extractQuery, depth);
      // Fold extracted tables/sources into the running web result so the
      // spreadsheet flow and disclosure UI see them.
      const asSearchResult: WebSearchResult = {
        query: extractQuery ?? urls[0]!,
        results: result.results.map((p) => ({
          title: p.url,
          snippet: p.content.slice(0, 600),
          url: p.url,
          image_url: p.images?.[0] ?? null,
        })),
        formatted_context: "",
        extracted_tables: result.extracted_tables,
        images: result.results.flatMap((p) => p.images ?? []).slice(0, 8),
      };
      const merged =
        result.results.length > 0
          ? mergeWebSearchResults(webSearchResult, asSearchResult)
          : webSearchResult;
      const toolBody =
        result.formatted_context?.trim() ||
        `No content could be extracted from the provided URLs.`;
      opts.onToolStatus?.(null);
      return { content: toolBody, webSearchResult: merged };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `web_extract failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "generate_spreadsheet") {
    try {
      const lastUser = [...opts.messages].reverse().find((m) => m.role === "user");
      const userPrompt = lastUser
        ? flattenMessageContent(lastUser.content as CloudChatMessage["content"])
        : "spreadsheet";
      const artifact = await Api.generateSpreadsheet(
        normalizeSpreadsheetPlan(args as Record<string, unknown>, {
          prompt: userPrompt,
          hasSourceData: false,
          // Host fills in when the user asked for color coding and the model omitted cell_fills.
          ensureColorFills: wantsSpreadsheetColorCoding(userPrompt),
        })
      );
      opts.onArtifact?.(artifact);
      return {
        content: JSON.stringify({
          ok: true,
          path: artifact.path,
          kind: artifact.kind ?? "xlsx",
        }),
        webSearchResult,
        artifact,
      };
    } catch (e) {
      return {
        content: `generate_spreadsheet failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "run_xlsx_python") {
    try {
      const code = typeof args.code === "string" ? args.code : "";
      if (!code.trim()) {
        return {
          content:
            "run_xlsx_python requires `code` — a full openpyxl script that saves to os.environ['NELA_XLSX_OUT'].",
          webSearchResult,
        };
      }
      const outputName =
        (typeof args.output_name === "string" && args.output_name.trim()) ||
        (typeof args.outputName === "string" && args.outputName.trim()) ||
        (typeof args.title === "string" && args.title.trim()) ||
        undefined;
      opts.onToolStatus?.("Building Excel workbook…");
      const artifact = await Api.runXlsxPython(code, outputName || undefined);
      opts.onArtifact?.(artifact);
      opts.onToolStatus?.(null);
      const formulaErrors = artifact.formulaErrors ?? [];
      return {
        content: JSON.stringify({
          ok: formulaErrors.length === 0,
          path: artifact.path,
          kind: artifact.kind ?? "xlsx",
          recalculated: artifact.recalculated ?? false,
          formula_errors: formulaErrors,
          warning: artifact.warning ?? null,
          ...(formulaErrors.length > 0
            ? {
                next:
                  "Fix the listed formula errors and call run_xlsx_python again with corrected openpyxl code.",
              }
            : {}),
        }),
        webSearchResult,
        artifact,
      };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `run_xlsx_python failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "generate_presentation") {
    try {
      const pool = opts.chartPool?.list() ?? [];
      let html =
        typeof args.html === "string" && args.html.trim().length > 0
          ? args.html
          : null;
      if (html && pool.length) {
        html = embedPoolChartsInHtml(html, pool);
      }
      const artifact = html
        ? await Api.generateHtml({
            title:
              (typeof args.title === "string" && args.title.trim()) ||
              "Presentation",
            archetype: "landing",
            sections: [],
            html,
            output_name:
              typeof args.output_name === "string"
                ? args.output_name
                : typeof args.title === "string"
                  ? args.title
                  : undefined,
          })
        : await Api.generatePresentation(args);
      opts.onArtifact?.(artifact);
      let slides: { n: number; title: string }[] = [];
      let pptxPath: string | null = null;
      let pptxWarning: string | undefined;
      try {
        const html = await Api.readFileText(artifact.path);
        slides = deckSlideIndexFromHtml(html);
        opts.onToolStatus?.("Writing PowerPoint file…");
        pptxPath = await materializeHtmlAsPptxArtifact(artifact.path);
      } catch (err) {
        pptxWarning = err instanceof Error ? err.message : String(err);
      }
      opts.onToolStatus?.(null);
      return {
        content: JSON.stringify({
          ok: true,
          path: artifact.path,
          kind: artifact.kind ?? "html",
          pptxPath,
          pptxWarning,
          slides,
          note: "Preview is the HTML path. pptxPath is the shareable PowerPoint file. Later edits must use edit_presentation on this path, not a new generate_presentation.",
        }),
        webSearchResult,
        artifact,
      };
    } catch (e) {
      return {
        content: `generate_presentation failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "edit_presentation") {
    try {
      const path = typeof args.path === "string" ? args.path.trim() : "";
      const ops = Array.isArray(args.ops) ? (args.ops as DeckOp[]) : [];
      if (!path) {
        return {
          content:
            "edit_presentation needs the deck html path from the last generate_presentation result.",
          webSearchResult,
        };
      }
      opts.onToolStatus?.("Updating slides…");
      const edited = await editExistingPresentation({ path, ops });
      opts.onToolStatus?.(null);
      const artifact: ArtifactResult = {
        path: edited.htmlPath,
        kind: "html",
        warning: edited.pptxWarning,
      };
      opts.onArtifact?.(artifact);
      return {
        content: JSON.stringify({
          ok: true,
          path: edited.htmlPath,
          pptxPath: edited.pptxPath,
          pptxWarning: edited.pptxWarning,
          changes: edited.changes,
          slides: edited.slides,
        }),
        webSearchResult,
        artifact,
      };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `edit_presentation failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "generate_html") {
    try {
      const pool = opts.chartPool?.list() ?? [];
      const payload = normalizeGenerateHtmlPayload(
        args as Record<string, unknown>
      );
      if (
        pool.length &&
        typeof payload.html === "string" &&
        payload.html.trim()
      ) {
        opts.onToolStatus?.("Embedding charts in HTML…");
        payload.html = embedPoolChartsInHtml(payload.html, pool);
        if (
          typeof payload.html === "string" &&
          payload.html.length > MAX_GENERATE_HTML_CHARS
        ) {
          payload.html =
            payload.html.slice(0, MAX_GENERATE_HTML_CHARS) +
            "\n<!-- NELA: html truncated for size -->";
        }
      }
      opts.onToolStatus?.("Writing HTML artifact…");
      const artifact = await withTimeout(
        Api.generateHtml(payload as never),
        GENERATE_HTML_TIMEOUT_MS,
        "generate_html"
      );
      opts.onArtifact?.(artifact);
      opts.onToolStatus?.(null);
      return {
        content: JSON.stringify({
          ok: true,
          path: artifact.path,
          kind: artifact.kind ?? "html",
        }),
        webSearchResult,
        artifact,
      };
    } catch (e) {
      opts.onToolStatus?.(null);
      return {
        content: `generate_html failed: ${e}`,
        webSearchResult,
      };
    }
  }

  if (name === "render_chart") {
    const pool = opts.chartPool;
    if (!pool) {
      return {
        content: JSON.stringify({
          ok: false,
          error: "render_chart is not available in this turn",
        }),
        webSearchResult,
      };
    }
    opts.onToolStatus?.("Rendering chart…");
    const result = pool.render({
      chart_type: typeof args.chart_type === "string" ? args.chart_type : undefined,
      title: typeof args.title === "string" ? args.title : undefined,
      labels: args.labels,
      values: args.values,
      series: Array.isArray(args.series) ? args.series : undefined,
      theme: typeof args.theme === "string" ? args.theme : undefined,
    });
    opts.onToolStatus?.(null);
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "computer_goal") {
    const rawGoal =
      typeof args.goal === "string"
        ? args.goal.trim()
        : typeof args.query === "string"
          ? args.query.trim()
          : "";
    if (!rawGoal) {
      return {
        content: JSON.stringify({
          ok: false,
          error: "computer_goal requires a goal string",
        }),
        webSearchResult,
      };
    }
    const goal = enrichComputerGoalWithPaths(
      rawGoal,
      collectLocalPathsForComputerGoal(opts, webSearchResult)
    );
    try {
      const { openComputerUseStartConfirm } = await import(
        "../../stores/computerUseStore"
      );
      const gate = await openComputerUseStartConfirm(goal);
      if (!gate.confirmed) {
        return {
          content: JSON.stringify({
            ok: false,
            reason: "user_cancelled",
            error: "User denied Computer Use for this goal",
          }),
          webSearchResult,
        };
      }
      opts.onToolStatus?.("Computer Use running…");
      const result = await Api.computerUseRun({ goal });
      return {
        content: JSON.stringify({
          ok: result.status === "ok" || result.status === "cancelled",
          status: result.status,
          summary: result.summary,
          runId: result.runId,
          nelaCalls: result.nelaCalls,
        }),
        webSearchResult,
      };
    } catch (e) {
      return {
        content: JSON.stringify({
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        }),
        webSearchResult,
      };
    }
  }

  if (name === "remember_user_fact") {
    const predicate =
      typeof args.predicate === "string" ? args.predicate.trim() : "";
    const factValue =
      typeof args.fact_value === "string"
        ? args.fact_value.trim()
        : typeof args.factValue === "string"
          ? args.factValue.trim()
          : "";
    if (!predicate || !factValue) {
      return {
        content: JSON.stringify({
          ok: false,
          error: "remember_user_fact requires predicate and fact_value",
        }),
        webSearchResult,
      };
    }
    const subject =
      typeof args.subject === "string" && args.subject.trim()
        ? args.subject.trim()
        : "user";
    const contextCondition =
      typeof args.context_condition === "string" && args.context_condition.trim()
        ? args.context_condition.trim()
        : typeof args.contextCondition === "string" && args.contextCondition.trim()
          ? args.contextCondition.trim()
          : null;
    try {
      opts.onToolStatus?.("Saving to memory…");
      const fact = await Api.memoryRememberFact({
        predicate,
        factValue,
        subject,
        contextCondition,
        explicit: true,
      });
      return {
        content: JSON.stringify({
          ok: true,
          id: fact.id,
          predicate: fact.predicate,
          factValue: fact.factValue,
          saved: true,
        }),
        webSearchResult,
      };
    } catch (e) {
      return {
        content: JSON.stringify({
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        }),
        webSearchResult,
      };
    }
  }

  if (name === "ask_followup") {
    const result = await executeAskFollowUp(
      {
        reason: typeof args.reason === "string" ? args.reason : undefined,
        questions: Array.isArray(args.questions)
          ? (args.questions as AskFollowUpArgs["questions"])
          : undefined,
        allow_attachments: Boolean(args.allow_attachments),
      },
      {
        turnId: opts.askFollowUpTurnId,
        signal: opts.signal,
        onStatus: opts.onToolStatus,
      }
    );
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "gmail_send") {
    const result = await executeGmailSend(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "gmail_read") {
    const result = await executeGmailRead(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "telegram_send") {
    const result = await executeTelegramSend(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "telegram_read") {
    const result = await executeTelegramRead(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "drive_search") {
    const result = await executeDriveSearch(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "drive_list_recent") {
    const result = await executeDriveListRecent(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "drive_get") {
    const result = await executeDriveGet(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
    };
  }

  if (name === "tally_status") {
    try {
      const status = await Api.tallyStatus();
      return { content: JSON.stringify(status), webSearchResult };
    } catch (e) {
      return {
        content: JSON.stringify({ connected: false, error: String(e) }),
        webSearchResult,
      };
    }
  }

  if (name === "tally_list_ledgers") {
    const result = await executeTallyListLedgers(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_trial_balance") {
    const result = await executeTallyTrialBalance(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_balance_sheet") {
    const result = await executeTallyBalanceSheet(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_profit_and_loss") {
    const result = await executeTallyProfitAndLoss(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_daybook") {
    const result = await executeTallyDaybook(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_outstanding") {
    const result = await executeTallyOutstanding(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_sales") {
    const result = await executeTallySales(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_sales_projection") {
    const result = await executeTallySalesProjection(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_cash_bank") {
    const result = await executeTallyCashBank(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
    });
    return { content: JSON.stringify(result), webSearchResult };
  }

  if (name === "tally_live_dashboard") {
    const result = await executeTallyLiveDashboard(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
      onArtifact: opts.onArtifact,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
      artifact:
        result &&
        typeof result === "object" &&
        "ok" in result &&
        result.ok &&
        "path" in result
          ? {
              path: result.path,
              kind: result.kind ?? "html",
            }
          : undefined,
    };
  }

  if (name === "tally_export_excel") {
    const result = await executeTallyExportExcel(args, {
      signal: opts.signal,
      onStatus: opts.onToolStatus,
      onArtifact: opts.onArtifact,
      attachmentSpreadsheetPaths: opts.attachmentSpreadsheetPaths,
    });
    return {
      content: JSON.stringify(result),
      webSearchResult,
      artifact:
        result &&
        typeof result === "object" &&
        "ok" in result &&
        result.ok &&
        "path" in result
          ? {
              path: result.path,
              kind: result.kind ?? "xlsx",
            }
          : undefined,
    };
  }

  return {
    content: `Unknown tool: ${name}`,
    webSearchResult,
  };
}

type ExecutedToolCall = {
  content: string;
  webSearchResult: WebSearchResult | null;
  artifact?: ArtifactResult;
};

/** Run a round of tool_calls in parallel, then merge citations in call order. */
async function executeToolCallsParallel(
  toolCalls: CloudToolCall[],
  opts: CloudNativeToolLoopOptions,
  webSearchResult: WebSearchResult | null
): Promise<{
  results: ExecutedToolCall[];
  webSearchResult: WebSearchResult | null;
  artifacts: ArtifactResult[];
}> {
  const kbCount = toolCalls.filter(
    (c) =>
      c.function.name === "search_knowledge_base" ||
      c.function.name === "file_search"
  ).length;
  if (kbCount > 1) {
    opts.onToolStatus?.(
      `Searching knowledge base (${kbCount} queries)`
    );
  } else {
    const summary = summarizeToolRound(toolCalls);
    if (summary) opts.onToolStatus?.(summary);
  }

  const results = await Promise.all(
    toolCalls.map(async (call) => {
      try {
        const executed = await executeToolCall(call, opts, null);
        try {
          const { isNelaE2E } = await import("../e2e/nelaE2eFlags");
          if (isNelaE2E()) {
            const { e2eRecordTool } = await import("../e2e/nelaE2eToolLog");
            e2eRecordTool(
              call.function.name,
              typeof executed.content === "string"
                ? executed.content
                : JSON.stringify(executed.content ?? null)
            );
          }
        } catch {
          /* E2E logging must never break the tool loop */
        }
        return executed;
      } catch (e) {
        if (
          (e instanceof DOMException && e.name === "AbortError") ||
          (e instanceof Error && e.name === "AbortError")
        ) {
          throw e;
        }
        // Keep the cloud loop alive: one broken tool must not dump to local.
        const message = e instanceof Error ? e.message : String(e);
        console.warn(`Tool ${call.function.name} failed:`, e);
        try {
          const { isNelaE2E } = await import("../e2e/nelaE2eFlags");
          if (isNelaE2E()) {
            const { e2eRecordTool } = await import("../e2e/nelaE2eToolLog");
            e2eRecordTool(
              call.function.name,
              JSON.stringify({ ok: false, error: message })
            );
          }
        } catch {
          /* ignore */
        }
        return {
          content: JSON.stringify({
            ok: false,
            error: message,
            tool: call.function.name,
          }),
          webSearchResult: null,
        };
      }
    })
  );

  let merged = webSearchResult;
  const artifacts: ArtifactResult[] = [];
  for (const executed of results) {
    if (executed.webSearchResult) {
      merged = mergeWebSearchResults(merged, executed.webSearchResult);
    }
    if (executed.artifact) artifacts.push(executed.artifact);
  }
  opts.onToolStatus?.(null);
  return { results, webSearchResult: merged, artifacts };
}

function summarizeToolRound(toolCalls: CloudToolCall[]): string | null {
  if (!toolCalls.length) return null;
  const labels = toolCalls.map((c) => {
    switch (c.function.name) {
      case "computer_goal":
        return "Computer Use";
      case "remember_user_fact":
        return "Saving to memory";
      case "web_search":
        return "Searching the web";
      case "search_knowledge_base":
      case "file_search":
        return "Searching your files";
      case "local_shell":
        return "Reading a local file";
      case "tally_status":
        return "Checking Tally connection";
      case "tally_list_ledgers":
        return "Exporting Tally ledgers";
      case "tally_trial_balance":
        return "Exporting trial balance";
      case "tally_balance_sheet":
        return "Exporting balance sheet";
      case "tally_profit_and_loss":
        return "Exporting profit and loss";
      case "tally_daybook":
        return "Exporting day book";
      case "tally_outstanding":
        return "Exporting outstanding balances";
      case "tally_sales":
        return "Exporting Tally sales";
      case "tally_sales_projection":
        return "Projecting sales from Tally history";
      case "tally_cash_bank":
        return "Exporting cash & bank";
      case "tally_live_dashboard":
        return "Opening live Tally dashboard";
      case "tally_export_excel":
        return "Exporting Tally to Excel";
      case "render_chart":
        return "Preparing chart";
      case "generate_html":
        return "Building HTML";
      case "gmail_list_messages":
      case "gmail_get_message":
        return "Reading Gmail";
      case "gmail_send":
        return "Sending email";
      default:
        return c.function.name.replace(/_/g, " ");
    }
  });
  const unique = [...new Set(labels)];
  if (unique.length === 1) return unique[0]!;
  if (unique.length === 2) return `${unique[0]} · ${unique[1]}`;
  return `${unique[0]} + ${unique.length - 1} more`;
}

/**
 * Prefer native cloud tools[] when routing to cloud; otherwise fall back to
 * the local JSON host-mediated web_search loop. Cloud failures fall back to
 * local with a short notice (same policy as streamChatByMode).
 */
export async function runCloudAwareToolLoop(
  opts: CloudNativeToolLoopOptions
): Promise<CloudNativeToolLoopResult> {
  let useCloud = willRouteToCloud({
    containsFileContext: opts.containsFileContext,
    userConfirmedCloudContext: opts.userConfirmedCloudContext,
  });

  // Gmail / Telegram / Drive tools only exist on the cloud tools[] loop.
  // If this turn needs them, prefer cloud when the user isn't locked to Local.
  const lastUser = [...opts.messages].reverse().find((m) => m.role === "user");
  const lastUserText = lastUser
    ? typeof lastUser.content === "string"
      ? lastUser.content
      : flattenMessageContent(lastUser.content as CloudChatMessage["content"])
    : "";
  let needsConnectors = false;
  try {
    if (
      looksLikeEmailRequest(lastUserText) &&
      (await Api.gmailStatus()).connected
    ) {
      needsConnectors = true;
    }
  } catch {
    /* ignore */
  }
  try {
    if (
      looksLikeTelegramRequest(lastUserText) &&
      (await Api.telegramStatus()).connected
    ) {
      needsConnectors = true;
    }
  } catch {
    /* ignore */
  }
  try {
    if (
      looksLikeDriveRequest(lastUserText) &&
      (await Api.driveStatus()).connected
    ) {
      needsConnectors = true;
    }
  } catch {
    /* ignore */
  }

  if (needsConnectors && !useCloud) {
    const preferredMode = useCloudStore.getState().preferredMode;
    const mode = cloudQualityModeForIntelligence(
      useModelStore.getState().intelligenceMode
    );
    if (preferredMode !== "local" && canAttemptCloud(mode)) {
      useCloud = true;
    }
  }

  const runLocal = async (notice?: string) => {
    let noticeSent = false;
    const onChunk = (chunk: string) => {
      if (notice && !noticeSent) {
        noticeSent = true;
        opts.onChunk(notice);
      }
      opts.onChunk(chunk);
    };
    const local = await runWebSearchToolLoop({
      messages: toTextMessages(opts.messages),
      webDepth: opts.webDepth,
      webEnabled: opts.webEnabled !== false,
      fileSearchEnabled: Boolean(opts.fileSearchEnabled),
      modelId: opts.modelId,
      signal: opts.signal,
      disableThinking: opts.disableThinking,
      generationOptions: opts.generationOptions,
      onChunk,
      onThinking: opts.onThinking,
      onToolStatus: opts.onToolStatus,
    });
    return {
      content: notice ? `${notice}${local.content}` : local.content,
      thinking: local.thinking,
      webSearchResult: local.webSearchResult,
      artifacts: [] as ArtifactResult[],
      model:
        local.model ||
        opts.modelId?.trim() ||
        useModelStore.getState().selectedModel?.trim() ||
        undefined,
    };
  };

  if (!useCloud) {
    if (needsConnectors) {
      return runLocal(
        "*Gmail and other connectors need NELA Cloud (not Local-only mode). Switch the mode to Auto or Cloud, then ask again.*\n\n"
      );
    }
    return runLocal();
  }

  try {
    return await runCloudNativeToolLoop(opts);
  } catch (err) {
    if (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw err;
    }
    // Stale Vite chunks after HMR — retry once, then stop. Never hand Tally/Gmail
    // turns to the local model (it has no connector tools).
    if (isStaleModuleImportError(err)) {
      console.warn("Cloud tool loop hit stale module import; retrying once:", err);
      try {
        return await runCloudNativeToolLoop(opts);
      } catch (retryErr) {
        if (
          (retryErr instanceof DOMException && retryErr.name === "AbortError") ||
          (retryErr instanceof Error && retryErr.name === "AbortError")
        ) {
          throw retryErr;
        }
        console.warn("Cloud tool loop retry failed:", retryErr);
        return {
          content:
            "*The app UI cache is stale (module failed to load). Quit NELA fully, restart `npm run tauri:dev`, then ask again. Tally and other connectors need Cloud — local fallback cannot run them.*\n\n",
          thinking: "",
          webSearchResult: null,
          artifacts: [],
        };
      }
    }
    if (needsConnectors) {
      console.warn("Cloud tool loop failed (connectors); not using local:", err);
      return {
        content: `*NELA Cloud hit an error — ${summarizeCloudErrorSafe(err)} Connectors need Cloud, so this turn was not sent to the local model. Please try again.*\n\n`,
        thinking: "",
        webSearchResult: null,
        artifacts: [],
      };
    }
    console.warn("Cloud tool loop failed; falling back to local:", err);
    return runLocal(formatCloudFallbackNotice(err));
  }
}

function summarizeCloudErrorSafe(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.trim() || "unknown error";
}

export async function runCloudNativeToolLoop(
  opts: CloudNativeToolLoopOptions
): Promise<CloudNativeToolLoopResult> {
  const turnId = opts.askFollowUpTurnId ?? `cloud-tools-${Date.now()}`;
  beginAskFollowUpTurn(turnId);
  const loopOpts: CloudNativeToolLoopOptions = {
    ...opts,
    askFollowUpTurnId: turnId,
  };

  const booksOnly = isTallyBooksOnlyActive();
  const webEnabled = booksOnly ? false : loopOpts.webEnabled !== false;
  const fileSearchEnabled = booksOnly ? false : Boolean(loopOpts.fileSearchEnabled);
  const privateMode = isPrivateMode();
  let gmailEnabled = false;
  let telegramEnabled = false;
  let driveEnabled = false;
  if (!booksOnly) {
    try {
      gmailEnabled = Boolean((await Api.gmailStatus()).connected);
    } catch {
      gmailEnabled = false;
    }
    try {
      telegramEnabled = Boolean((await Api.telegramStatus()).connected);
    } catch {
      telegramEnabled = false;
    }
    try {
      driveEnabled = Boolean((await Api.driveStatus()).connected);
    } catch {
      driveEnabled = false;
    }
  }
  let tallyAddon = false;
  let tallyEnabled = false;
  try {
    const { hasTallyConnectorAccess } = await import("../tallyAccess");
    tallyAddon = hasTallyConnectorAccess();
    tallyEnabled =
      tallyAddon && Boolean((await Api.tallyStatus()).connected);
  } catch {
    tallyAddon = false;
    tallyEnabled = false;
  }
  const tools = buildCloudChatTools({
    webEnabled,
    fileSearchEnabled,
    // Default ON in cloud chat. Callers that must suppress artifacts (research-only
    // passes) set includeMcpTools: false explicitly.
    mcpEnabled: !privateMode && loopOpts.includeMcpTools !== false,
    chartEnabled: !privateMode && Boolean(loopOpts.chartEnabled),
    askFollowUpEnabled: true,
    gmailEnabled,
    telegramEnabled,
    driveEnabled,
    tallyEnabled,
    computerUseEnabled: booksOnly ? false : Boolean(loopOpts.computerUseEnabled),
  }).filter(
    (t) => !(privateMode && ARTIFACT_CREATING_TOOLS.has(t.function.name))
  );

  let messages = toCloudMessages(loopOpts.messages);
  // Dynamic (non-cached) reminder so the model actually uses available tools.
  const hasWebSearch = tools.some((t) => t.function.name === "web_search");
  const hasFileSearch = tools.some(
    (t) => t.function.name === "search_knowledge_base"
  );
  const hasRenderChart = tools.some((t) => t.function.name === "render_chart");
  const hasAskFollowUp = tools.some((t) => t.function.name === "ask_followup");
  const hasGmail = tools.some(
    (t) => t.function.name === "gmail_send" || t.function.name === "gmail_read"
  );
  const hasTelegram = tools.some(
    (t) => t.function.name === "telegram_send" || t.function.name === "telegram_read"
  );
  const hasDrive = tools.some(
    (t) =>
      t.function.name === "drive_search" ||
      t.function.name === "drive_list_recent" ||
      t.function.name === "drive_get"
  );
  const hasTally = tools.some((t) => t.function.name.startsWith("tally_"));
  const hasRemember = tools.some((t) => t.function.name === "remember_user_fact");
  const hasComputerUse = tools.some((t) => t.function.name === "computer_goal");
  const hasSpreadsheet = tools.some((t) => t.function.name === "generate_spreadsheet");
  const hasXlsxPython = tools.some((t) => t.function.name === "run_xlsx_python");
  const hasHtml = tools.some((t) => t.function.name === "generate_html");
  const hasPresentation = tools.some(
    (t) => t.function.name === "generate_presentation"
  );
  if (
    hasWebSearch ||
    hasFileSearch ||
    hasRenderChart ||
    hasAskFollowUp ||
    hasGmail ||
    hasTelegram ||
    hasDrive ||
    hasTally ||
    tallyAddon ||
    hasRemember ||
    hasComputerUse ||
    hasSpreadsheet ||
    hasXlsxPython ||
    hasHtml ||
    hasPresentation
  ) {
    const parts: string[] = [];
    if (hasSpreadsheet || hasXlsxPython || hasHtml || hasPresentation) {
      parts.push(
        "Artifact tool routing: " +
          (hasXlsxPython
            ? "For analyst-quality / color-coded / titled Excel (financial models, legends, font sizes, merges), " +
              "prefer run_xlsx_python with openpyxl — save via wb.save(os.environ['NELA_XLSX_OUT']). "
            : "") +
          (hasSpreadsheet
            ? "Use generate_spreadsheet for simple tabular sheets[{name,headers,rows}]. " +
              "Never build an “Excel-compatible HTML table” with generate_html. "
            : "") +
          (hasHtml
            ? "Use generate_html only for web pages / interactive dashboards (charts UI), not for Excel files. "
            : "") +
          (hasPresentation
            ? "Use generate_presentation for slide decks. "
            : "") +
          "After web research for a spreadsheet request: call run_xlsx_python or generate_spreadsheet — do not stop at HTML or paste CSV. " +
          "local_shell is read-only file inspection only — it is NOT the Excel Python sandbox. " +
          "Never tell the user Python is unavailable; call run_xlsx_python instead."
      );
    }
    if (hasSpreadsheet || hasXlsxPython) {
      parts.push(spreadsheetSkillReminder());
      parts.push(
        "Spreadsheet quality check: " +
          (hasXlsxPython
            ? "prefer run_xlsx_python for rich workbooks; round all numbers to 2 decimal places and set number_format 0.00 / #,##0.00 (0.00% for ratios) unless the user asked for different precision; "
            : "") +
          "never paste ```csv``` or Sheet1 blocks into chat; " +
          "never put narrative-only junk on a Sheet1 tab."
      );
    }
    if (hasPresentation) {
      parts.push(presentationSkillReminder());
    }
    if (hasComputerUse) {
      parts.push(
        "You have computer_goal to operate the user's real computer via Computer Use. " +
          "Websites run in the user's Chrome (Browser Harness). " +
          "Call it with a short concrete goal when they ask you to open sites, click, type, control apps, " +
          "or open a local file in a system app (e.g. PDF viewer). " +
          "For local files: first search_knowledge_base if needed, then call computer_goal with the absolute path " +
          "in the goal string (e.g. 'Open /home/…/amogh_latest_resume.pdf in the system PDF viewer'). " +
          "The user must approve before it runs. Do not invent results — wait for the tool response summary."
      );
    }
    if (hasRemember) {
      parts.push(
        "You have remember_user_fact to write durable facts about the user to on-device memory. " +
          "When the user clearly states or strongly implies lasting personal context (employer, role, name, preferences), " +
          "call it once with a short predicate and value — e.g. employer=Morgan Stanley from 'my manager at Morgan Stanley…'. " +
          "Do not announce the save unless asked; continue answering the user's question. Skip ephemeral or speculative details."
      );
    }
    if (hasWebSearch) {
      parts.push(
        "You have a web_search tool. Call it ONLY when you need live web facts — never automatically. " +
          "Every call MUST include query and depth (snippet | full | standard | deep). " +
          "snippet = quick facts; full = richer page content; standard = multi-facet research; deep = exhaustive multi-facet research. " +
          "Never write a research plan or list of search queries into the chat — search planning is done by the host. " +
          "For multi-facet work, call web_search with depth=standard|deep (or emit several web_search tool calls). " +
          `For anything time-sensitive, put the requested period in the query (e.g. "Q${currentQuarter()} ${new Date().getFullYear()}") and set time_range to keep results recent; ` +
          "if the first results are from an older year than requested, search again with the explicit period before concluding the data does not exist. " +
          "Follow-ups inherit the prior topic. Cite web results with inline [n] markers only (no raw URLs)."
      );
    }
    if (hasFileSearch) {
      parts.push(
        "You have a search_knowledge_base tool for the user's local indexed document graph. " +
          "Call it ONLY when the user clearly needs their own files/notes/PDFs/slides — never for general web topics (travel, news, public facts). " +
          "Prefer higher top_k (25–40) so graph retrieval can surface related chunks; use 10–15 only for pinpoint lookups. " +
          "For multiple facets, emit several search_knowledge_base tool calls in the same turn — they run in parallel. " +
          "Cite local sources with inline [n] markers only (no raw file paths or Sources list)."
      );
      parts.push(
        "You also have local_shell for deep-reading files after search_knowledge_base returns absolute paths. " +
          "Allowed argv programs only: ls, cat, head, tail, wc, grep, rg, find (no -exec/-delete). " +
          'Pass argv as a string array, e.g. ["head","-n","50","/abs/path"]. Never bash/sh -c, pipes, or writes. ' +
          "Typical flow: search_knowledge_base → local_shell on a returned path when snippets are insufficient."
      );
    }
    if (hasRenderChart) {
      parts.push(
        "You have a render_chart tool for dashboards and plots. Call it with chart_type (bar|pie|line|timeline|dual_line|grouped_bar), title, labels[], and values[] — mix types, not all bars. For dual_line/grouped_bar also pass series[]. " +
          "never invent Chart.js or hand-written echarts.init. Embed the returned nela-chart:N token in HTML as " +
          '<div data-nela-chart="nela-chart:N"></div>.'
      );
    }
    if (hasAskFollowUp) {
      parts.push(
        "You have ask_followup for a sparse popup when required facts are missing (numbers, files, ambiguous target). " +
          "Use at most once per turn; never for chit-chat; never invent missing data."
      );
    }
    if (hasGmail) {
      parts.push(
        "You can send email with gmail_send (to, subject, body; optional cc/bcc). " +
          "Put every To address in `to` (array or comma-separated). Use cc/bcc when asked. " +
          "The user will confirm the draft in the app before anything is sent. " +
          "Never claim an email was sent until the tool result has sent=true. " +
          "If they cancel, say it was not sent. " +
          "Do not add a NELA logo or “sent using nela” line — NELA appends that footer. " +
          "You can read mail with gmail_read (optional max_results 1–5, query, purpose). " +
          "For “latest email / summarize my email”, call gmail_read with max_results=1. " +
          "The user must Allow once before any message is fetched. " +
          "Summarize only from the tool result; never invent inbox contents. " +
          "If needsReauth or ok=false, ask them to Disconnect and Connect Gmail again for read access."
      );
    } else {
      const lastUser = [...messages]
        .reverse()
        .find((m) => m.role === "user");
      const lastUserText = lastUser
        ? flattenMessageContent(lastUser.content)
        : "";
      if (looksLikeEmailRequest(lastUserText)) {
        useGmailConnectPromptStore.getState().show();
        parts.push(
          "Gmail is not connected. Tell the user to tap Connect Gmail on the card in chat " +
            "(or Settings → Connections). Never claim mail was sent or read."
        );
      }
    }
    if (hasTelegram) {
      parts.push(
        "You can send Telegram with telegram_send (to, body). " +
          "Put the chat in `to` as the name shown in the Telegram chat list (from telegram_read), not @username unless that is all you have. " +
          "The user will confirm the draft in the app before anything is sent. " +
          "Never claim a message was sent until the tool result has sent=true. " +
          "If they cancel, say it was not sent. " +
          "You can list recent chats with telegram_read (omit chat; max_results 1–10). " +
          "You can read a thread with telegram_read (chat = saved name, max_results 1–20). " +
          "The user must Allow once before any preview or history is fetched. " +
          "Summarize only from the tool result; never invent Telegram contents."
      );
    } else {
      const lastUser = [...messages]
        .reverse()
        .find((m) => m.role === "user");
      const lastUserText = lastUser
        ? flattenMessageContent(lastUser.content)
        : "";
      if (looksLikeTelegramRequest(lastUserText)) {
        useTelegramConnectPromptStore.getState().show();
        parts.push(
          "Telegram is not connected. Tell the user to tap Connect Telegram on the card in chat " +
            "(or Settings → Connections). Never claim a Telegram message was sent or read."
        );
      }
    }
    if (hasDrive) {
      parts.push(
        "You can use Google Drive tools when connected: " +
          "drive_search (query, optional max_results, purpose) to find files and get open links; " +
          "drive_list_recent for recently modified files; " +
          "drive_get (file_id, purpose) to fetch metadata + truncated text for Docs/Sheets/PDFs/plain text and summarize. " +
          "Always include webViewLink in your reply when the tool returns it. " +
          "The user must Allow once before each Drive access. " +
          "Never invent Drive files. If text is missing (scanned-image PDFs / binary), still share the link and say content wasn’t extractable. " +
          "If needsReauth or ok=false, ask them to reconnect Google Drive in Settings → Connections."
      );
    } else {
      const lastUser = [...messages]
        .reverse()
        .find((m) => m.role === "user");
      const lastUserText = lastUser
        ? flattenMessageContent(lastUser.content)
        : "";
      if (looksLikeDriveRequest(lastUserText)) {
        useDriveConnectPromptStore.getState().show();
        parts.push(
          "Google Drive is not connected. Tell the user to tap Connect Drive on the card in chat " +
            "(or Settings → Connections). Never invent Drive file links or contents."
        );
      }
    }
    if (booksOnly) {
      parts.push(
        "TALLY ONLY is on. Answer using Tally tool results only. " +
          "Web search, documents, email, Drive, Telegram, and general outside knowledge are disabled. " +
          "Do not invent balances, voucher counts, or dates. " +
          "If Tally cannot answer the question, say so plainly instead of filling the gap from the web or memory."
      );
    }
    if (hasTally) {
      if (privateMode) {
        parts.push(
          "You can read TallyPrime (localhost XML HTTP, read-only): " +
            "tally_status; tally_list_ledgers; tally_trial_balance; tally_balance_sheet; tally_profit_and_loss; tally_daybook; tally_outstanding; tally_sales; tally_sales_projection; tally_cash_bank. " +
            "Private mode is text-only — do NOT create Excel/HTML dashboards or file artifacts. " +
            "Answer with text summaries only. Tell the user to switch to Cloud for live dashboards or Excel exports. " +
            "Infer implicit finance questions: profitable / P&L → tally_profit_and_loss; balance sheet → tally_balance_sheet; projection / forecast / next year sales → tally_sales_projection. " +
            "You may call several Tally tools, including across multiple rounds, until you have the books data the question needs. If one tool does not fully answer a variant question, call the other tools that can supply the missing history, then analyze those returned figures. " +
            "Prefer tally_sales_projection for forecasts, with segment=export for international/export sales. If that result does not cover the requested slice, use sales summary byMonth / byMonthExport / byParty or another export, then compute from those complete totals. " +
            "Do not stop at “not possible” while Tally still has the underlying data. Do not treat a capped voucher list as full history. Do not invent figures or scale a total projection by ledger closing-balance shares. Repeat the disclaimer that a forecast is a projection from past sales, not a promise. " +
            "Never invent balances."
        );
      } else {
      const sheetPaths = (opts.attachmentSpreadsheetPaths ?? []).filter(Boolean);
      const sheetNote = sheetPaths.length
        ? ` Attached spreadsheet path(s) for format matching: ${sheetPaths.join(" · ")}. ` +
          "If the user wants Tally data in that example's format, call tally_export_excel with match_template=true, " +
          "template_path (or omit to use the first attached spreadsheet), and a full column_map " +
          "(example header → Tally field). Never guess headers from synonyms."
        : " If the user attaches an example Excel and asks for the same format, call tally_export_excel with match_template=true, template_path, and column_map.";
      parts.push(
        "You can read TallyPrime (localhost XML HTTP, read-only): " +
          "tally_status; tally_list_ledgers; tally_trial_balance; tally_balance_sheet; tally_profit_and_loss; tally_daybook; tally_outstanding; tally_sales; tally_sales_projection; tally_cash_bank; " +
          "tally_live_dashboard (LIVE KPIs + pie/bar/line charts that Refresh from Tally — DEFAULT for any dashboard/visualization/report); " +
          "tally_export_excel (downloadable .xlsx with Raw/Pivot/Summary, or a sheet matching an attached example Excel). " +
          "For a complete dashboard: call tally_live_dashboard ONCE and set focus to the right tab " +
          "(daybook | sales | cash_bank | outstanding | trial_balance). Tabs already include multi-chart layouts. " +
          "HYBRID: only when the user explicitly asks for a custom chart layout / unusual mix (e.g. “custom HTML with dual_line”), " +
          "fetch via tally_* then call render_chart (mix chart_type) + compact generate_html — never invent figures. " +
          "Do NOT invent multiple HTML files or claim dashboards exist unless the tool returned ok=true with a path — chips appear automatically from tool results. " +
          "Do NOT bake figures into generate_html for standard dashboards. Do NOT pass Tally row arrays into generate_spreadsheet — use tally_export_excel instead. " +
          "Use tally_* exports for Q&A about specific balances. Never invent balances. " +
          "Infer implicit finance questions even when the user does not say Tally: “are we profitable?” → tally_profit_and_loss; “what is the balance sheet?” → tally_balance_sheet; “what is my projection into 2027” / forecast / next-year sales → tally_sales_projection. " +
          "You may call several Tally tools, including across multiple rounds, until you have the books data the question needs. If one tool does not fully answer a variant question, call the other tools that can supply the missing history, then analyze those returned figures. " +
          "Prefer tally_sales_projection for forecasts, with segment=export for international/export sales. If that result does not cover the requested slice, use sales summary byMonth / byMonthExport / byParty or another export, then compute from those complete totals. " +
          "Do not stop at “not possible” while Tally still has the underlying data. Do not treat a capped voucher list as full history. Do not invent figures or scale a total projection by Sales vs Sales - Export closing balances. Repeat the disclaimer that a forecast is a projection from past sales, not a promise." +
          sheetNote
      );
      }
      const companyMemory = companyFileForPrompt();
      if (companyMemory) parts.push(companyMemory);
    } else if (tallyAddon) {
      parts.push(
        "Tally is not connected. If the user is asking about their books, profit, balance sheet, cash, sales, or a forecast from their accounts, tell them to open Settings → Connections → Connect Tally " +
          "(enable HTTP Server in TallyPrime on localhost, usually port 9000). " +
          "Never invent accounting figures."
      );
    }
    const hint = parts.join(" ");
    const firstSystem = messages.findIndex((m) => m.role === "system");
    if (firstSystem >= 0) {
      messages = [
        ...messages.slice(0, firstSystem + 1),
        { role: "system", content: hint },
        ...messages.slice(firstSystem + 1),
      ];
    } else {
      messages = [{ role: "system", content: hint }, ...messages];
    }
  }

  let webSearchResult: WebSearchResult | null = null;
  const artifacts: ArtifactResult[] = [];
  let thinking = "";
  let lastContent = "";
  let lastModel: string | undefined;
  let lastCreditsRemaining: number | undefined;
  let lastAnnotations: FileAnnotation[] | undefined;
  let payloadRepairs = 0;
  let csvDumpRepairs = 0;
  /** Host-run web_search after a leaked research plan, so the turn does not stop. */
  let plannerAutoRetries = 0;

  const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
  const lastUserPrompt = lastUserMsg
    ? flattenMessageContent(lastUserMsg.content as CloudChatMessage["content"])
    : "";
  const excelIntent = userAskedForSpreadsheetArtifact(lastUserPrompt);
  const workbookTools = tools.filter(
    (t) =>
      t.function.name === "generate_spreadsheet" ||
      t.function.name === "run_xlsx_python"
  );
  const canGenerateSpreadsheet = workbookTools.length > 0;
  const hasSpreadsheetArtifact = () =>
    artifacts.some((a) => /\.(xlsx|xlsm|csv)$/i.test(a.path));
  const workbookStillOwed = () =>
    excelIntent && canGenerateSpreadsheet && !hasSpreadsheetArtifact();

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      // Never force tools — only run when the model emits tool_calls.
      const toolChoice = "auto" as const;

      // Don't stream intermediate tool-decision tokens to the chat bubble.
      const decision = await streamCloudRound(
        messages,
        tools,
        {
          ...loopOpts,
          onThinking: (t) => {
            thinking += t;
            loopOpts.onThinking(t);
          },
          onChunk: () => {
            /* suppress until final prose or no-tool answer */
          },
        },
        toolChoice
      );

      lastContent = decision.content;
      if (decision.model?.trim()) lastModel = decision.model.trim();
      if (typeof decision.creditsRemaining === "number") {
        lastCreditsRemaining = decision.creditsRemaining;
      }
      if (decision.annotations?.length) {
        lastAnnotations = decision.annotations;
      }

      const toolCalls = decision.tool_calls ?? [];

      if (!toolCalls.length) {
        const content = decision.content.trim();
        const isPlannerDump =
          Boolean(content) && looksLikeMisplacedToolOrPlannerPayload(content);

        if (
          isPlannerDump &&
          payloadRepairs < maxToolPayloadRepairs() &&
          round + 1 < MAX_TOOL_ROUNDS
        ) {
          payloadRepairs += 1;
          loopOpts.onToolStatus?.("Fixing tool call…");
          messages = [
            ...messages,
            {
              role: "assistant",
              content: decision.content || null,
              ...(decision.annotations?.length
                ? { annotations: decision.annotations }
                : {}),
            },
            {
              role: "user",
              content: toolCallRepairUserMessage("native"),
            },
          ];
          continue;
        }

        // Leaked research plan: run the searches here (fast mode does this often).
        // Do not stop the turn or ask the user to resend.
        if (isPlannerDump && hasWebSearch && plannerAutoRetries < 1) {
          plannerAutoRetries += 1;
          let queries = extractQueriesFromFacetDump(content);
          if (queries.length === 0) {
            const fromPrompt = lastUserPrompt.replace(/\s+/g, " ").trim().slice(0, 180);
            if (fromPrompt.length > 2) queries = [fromPrompt];
          }
          if (queries.length > 0) {
            loopOpts.onToolStatus?.(
              queries.length > 1
                ? `Searching the web (${queries.length} queries)…`
                : `Searching the web for “${queries[0]}”…`
            );
            const syntheticCalls: CloudToolCall[] = queries.map((q, i) => ({
              id: `facet-salvage-${round}-${i}`,
              type: "function",
              function: {
                name: "web_search",
                arguments: JSON.stringify({
                  query: q,
                  depth: "standard",
                }),
              },
            }));
            messages = [
              ...messages,
              {
                role: "assistant",
                content: null,
                tool_calls: syntheticCalls,
              },
            ];
            const batch = await executeToolCallsParallel(
              syntheticCalls,
              loopOpts,
              webSearchResult
            );
            webSearchResult = batch.webSearchResult;
            artifacts.push(...batch.artifacts);
            messages = [
              ...messages,
              ...syntheticCalls.map((call, i) => ({
                role: "tool" as const,
                tool_call_id: call.id,
                name: call.function.name,
                content: batch.results[i]!.content,
              })),
              {
                role: "user",
                content:
                  "Web research is done. Do not write any JSON. " +
                  "Answer in prose with inline [n] citations, or call run_xlsx_python if the user asked for Excel.",
              },
            ];
            if (round + 1 < MAX_TOOL_ROUNDS) continue;
            break;
          }
        }

        if (isPlannerDump) {
          // Plan leaked again after the automatic search. Drop it and finish
          // the turn (workbook build, then a prose reply) instead of stopping.
          messages = [
            ...messages,
            { role: "assistant", content: null },
            {
              role: "user",
              content: workbookStillOwed()
                ? "Do not write JSON. Call run_xlsx_python now with the figures already gathered."
                : "Do not write JSON. Answer the user in prose with inline [n] citations.",
            },
          ];
          break;
        }

        // Model pasted a CSV workbook into chat instead of generate_spreadsheet.
        const csvDump =
          content &&
          excelIntent &&
          canGenerateSpreadsheet &&
          looksLikeCsvWorkbookDump(content);
        if (csvDump && round + 1 < MAX_TOOL_ROUNDS && csvDumpRepairs < 1) {
          csvDumpRepairs += 1;
          loopOpts.onToolStatus?.("Fixing spreadsheet tool call…");
          messages = [
            ...messages,
            {
              role: "assistant",
              content: decision.content || null,
              ...(decision.annotations?.length
                ? { annotations: decision.annotations }
                : {}),
            },
            {
              role: "user",
              content: spreadsheetCsvDumpRepairUserMessage(),
            },
          ];
          continue;
        }
        if (csvDump) {
          const salvaged = await salvageCsvWorkbookDumpToArtifact(
            content,
            lastUserPrompt,
            loopOpts
          );
          if (salvaged) {
            artifacts.push(salvaged);
            const note =
              `Created a spreadsheet from the gathered figures (${salvaged.path.split(/[/\\]/).pop() ?? "workbook.xlsx"}).`;
            loopOpts.onChunk(note);
            return {
              content: note,
              thinking,
              webSearchResult,
              artifacts,
              model: lastModel,
              creditsRemaining: lastCreditsRemaining,
              fileAnnotations: lastAnnotations,
            };
          }
        }

        // Prose like "Now building the workbook…" with no tool call — go build it.
        if (workbookStillOwed()) {
          if (content) {
            messages = [
              ...messages,
              { role: "assistant", content: decision.content },
            ];
          }
          break;
        }

        if (content) {
          loopOpts.onChunk(decision.content);
        }
        return {
          content: decision.content,
          thinking,
          webSearchResult,
          artifacts,
          model: lastModel,
          creditsRemaining: lastCreditsRemaining,
          fileAnnotations: lastAnnotations,
        };
      }

      // Append assistant tool_calls message
      messages = [
        ...messages,
        {
          role: "assistant",
          content: decision.content || null,
          tool_calls: toolCalls,
          ...(decision.annotations?.length
            ? { annotations: decision.annotations }
            : {}),
        },
      ];

      {
        const batch = await executeToolCallsParallel(
          toolCalls,
          loopOpts,
          webSearchResult
        );
        webSearchResult = batch.webSearchResult;
        artifacts.push(...batch.artifacts);
        messages = [
          ...messages,
          ...toolCalls.map((call, i) => ({
            role: "tool" as const,
            tool_call_id: call.id,
            name: call.function.name,
            content: batch.results[i]!.content,
          })),
        ];
      }

      if (round + 1 < MAX_TOOL_ROUNDS) {
        loopOpts.onToolStatus?.("Thinking…");
        const remaining = MAX_TOOL_ROUNDS - (round + 1);
        const owed = workbookStillOwed();
        const nextHintParts: string[] = [
          owed
            ? `You have ~${remaining} research rounds left. Building the workbook with run_xlsx_python does NOT use up this budget — it is always allowed.`
            : `You have ~${remaining} tool rounds left.`,
        ];
        if (owed && remaining <= 2) {
          nextHintParts.push(
            "Stop researching now: call run_xlsx_python in your next reply using the figures gathered so far (label anything unverified)."
          );
        } else if (owed) {
          nextHintParts.push(
            "As soon as you have enough figures for the workbook, call run_xlsx_python instead of searching more."
          );
        }
        if (hasWebSearch) {
          nextHintParts.push(
            "If you still need more web facts, call web_search again with a NEW query and an explicit depth (snippet|full|standard|deep)."
          );
        }
        if (hasFileSearch) {
          nextHintParts.push(
            "Only if you still need local-file context the user asked about, call search_knowledge_base (multiple parallel calls OK) with refined queries, then local_shell to deep-read absolute paths."
          );
        }
        if (hasTally) {
          nextHintParts.push(
            "If the Tally results so far do not fully answer the question, call another tally_* tool for the missing books data and then analyze. Do not end with “not possible” while another export can still supply the figures."
          );
        }
        nextHintParts.push(
          owed
            ? "Otherwise call run_xlsx_python now to build the workbook — do not end your turn with prose only."
            : "Otherwise answer in prose with inline [n] citations only (no raw URLs/paths or Sources list)."
        );
        messages = [
          ...messages,
          {
            role: "user",
            content: nextHintParts.join(" "),
          },
        ];
      }
    }

    // User asked for Excel but research used every round: build it with only the
    // workbook tools attached, before the tool-less finale can end the turn.
    const workbookOk = () =>
      artifacts.some(
        (a) =>
          /\.(xlsx|xlsm|csv)$/i.test(a.path) && !(a.formulaErrors?.length)
      );
    for (
      let attempt = 0;
      attempt < MAX_WORKBOOK_BUILD_ROUNDS &&
      excelIntent &&
      canGenerateSpreadsheet &&
      !workbookOk();
      attempt++
    ) {
      if (attempt > 0 && !hasSpreadsheetArtifact()) break;
      loopOpts.onToolStatus?.(
        attempt === 0 ? "Building the workbook…" : "Fixing workbook formulas…"
      );
      if (attempt === 0) {
        messages = [
          ...messages,
          {
            role: "user",
            content:
              "Research is finished — no more searching. Build the workbook now by calling run_xlsx_python " +
              "with the figures gathered above (label anything unverified). Do not reply with prose.",
          },
        ];
      }
      const build = await streamCloudRound(
        messages,
        workbookTools,
        {
          ...loopOpts,
          onThinking: (t) => {
            thinking += t;
            loopOpts.onThinking(t);
          },
          onChunk: () => {},
        },
        "required"
      );
      if (build.model?.trim()) lastModel = build.model.trim();
      if (typeof build.creditsRemaining === "number") {
        lastCreditsRemaining = build.creditsRemaining;
      }
      const buildCalls = build.tool_calls ?? [];
      if (!buildCalls.length) break;
      messages = [
        ...messages,
        { role: "assistant", content: build.content || null, tool_calls: buildCalls },
      ];
      const batch = await executeToolCallsParallel(
        buildCalls,
        loopOpts,
        webSearchResult
      );
      artifacts.push(...batch.artifacts);
      messages = [
        ...messages,
        ...buildCalls.map((call, i) => ({
          role: "tool" as const,
          tool_call_id: call.id,
          name: call.function.name,
          content: batch.results[i]!.content,
        })),
      ];
    }
    if (excelIntent && canGenerateSpreadsheet && hasSpreadsheetArtifact()) {
      messages = [
        ...messages,
        {
          role: "user",
          content:
            "The workbook is saved and shown to the user as a file chip. In 2–4 sentences, summarize what it contains " +
            "and note any figures you could not verify. Do not paste the data or write code.",
        },
      ];
    }

    // Final prose turn without tools — buffer first so facet JSON never streams live.
    const finale = await new Promise<{
      content: string;
      model?: string;
      creditsRemaining?: number;
      annotations?: FileAnnotation[];
    }>((resolve, reject) => {
        let content = "";
        streamChatByMode({
          messages,
          intent: "quick_chat",
          containsFileContext: loopOpts.containsFileContext ?? false,
          userConfirmedCloudContext: loopOpts.userConfirmedCloudContext,
          contextSource: loopOpts.contextSource,
          plugins: loopOpts.plugins,
          modelId: loopOpts.modelId,
          signal: loopOpts.signal,
          disableThinking: loopOpts.disableThinking,
          disableLocalFallback: true,
          generationOptions: loopOpts.generationOptions,
          onChunk: (chunk) => {
            content += chunk;
            // Do not stream yet — may be a facet-plan dump.
          },
          onThinking: (t) => {
            thinking += t;
            loopOpts.onThinking(t);
          },
          onFinish: (meta) =>
            resolve({
              content,
              model: meta?.model,
              creditsRemaining: meta?.creditsRemaining,
              annotations: meta?.annotations,
            }),
          onError: reject,
        });
      }
    );
    if (finale.model?.trim()) lastModel = finale.model.trim();
    if (typeof finale.creditsRemaining === "number") {
      lastCreditsRemaining = finale.creditsRemaining;
    }
    if (finale.annotations?.length) {
      lastAnnotations = finale.annotations;
    }

    let finaleContent = finale.content || lastContent;
    if (
      finaleContent &&
      looksLikeMisplacedToolOrPlannerPayload(finaleContent)
    ) {
      finaleContent = hasSpreadsheetArtifact()
        ? "The workbook is saved. It uses the figures gathered above; anything that could not be verified is noted in the file."
        : "";
    }
    if (finaleContent) {
      loopOpts.onChunk(finaleContent);
    }

    return {
      content: finaleContent,
      thinking,
      webSearchResult,
      artifacts,
      model: lastModel,
      creditsRemaining: lastCreditsRemaining,
      fileAnnotations: lastAnnotations,
    };
  } finally {
    loopOpts.onToolStatus?.(null);
  }
}

/**
 * Cloud Smart/Deep artifact prelude: let the OpenRouter model call web_search
 * (and optionally search_knowledge_base) with its own concise queries.
 * Returns merged search results for grounding; does not write the artifact.
 */
export async function runCloudArtifactWebResearch(opts: {
  artifactRequest: string;
  schemaId: string;
  webDepth?: "snippets" | "full";
  /** When true, expose local Doc Graph search alongside web_search. */
  fileSearchEnabled?: boolean;
  /** Filenames already on this turn — do not search the local library for them. */
  attachedFileNames?: string[];
  /** Recent chat content the model should assess for relevance. */
  priorContent?: string;
  signal?: AbortSignal;
  onStatus?: (status: string | null) => void;
}): Promise<WebSearchResult | null> {
  const webDepth = opts.webDepth ?? "snippets";
  const priorContent = opts.priorContent?.trim() ?? "";
  const attachedNames = (opts.attachedFileNames ?? []).filter(Boolean);
  const fileSearchEnabled =
    Boolean(opts.fileSearchEnabled) && attachedNames.length === 0;
  const kind =
    opts.schemaId === "presentation_synthesis"
      ? "presentation"
      : opts.schemaId === "spreadsheet_synthesis"
        ? "spreadsheet"
        : opts.schemaId === "html_synthesis"
          ? "webpage"
          : "artifact";

  const localHint = fileSearchEnabled
    ? " You may optionally call search_knowledge_base with SHORT keyword queries if (and only if) the request clearly needs the user's indexed local files; use local_shell afterward to deep-read absolute paths. Do not search local files for general travel / web topics. "
    : attachedNames.length > 0
      ? ` The user already attached: ${attachedNames.join(", ")}. Those files will be loaded for the artifact. Do not call search_knowledge_base. Only web-search for public facts missing from the attachments. `
      : " ";

  const researchOpts: CloudNativeToolLoopOptions = {
    messages: [
      {
        role: "system",
        content:
          `You are researching facts to ground a ${kind} the user will generate next. ` +
          "Call web_search repeatedly with SHORT keyword queries covering DIFFERENT facets " +
          "(e.g. flights, destinations, day activities, seasons, transport)." +
          localHint +
          "Never paste the full user prompt as the query. Prefer depth=snippet (fast). " +
          "Call web_extract only for 1–3 URLs that need full page text. " +
          `You may search up to ${MAX_ARTIFACT_WEB_RESEARCH_ROUNDS} times. After enough research, reply with a one-line acknowledgement — do not write the artifact.`,
      },
      {
        role: "user",
        content:
          (priorContent
            ? `Candidate context from the recent chat:\n${priorContent.slice(0, 4000)}\n\n` +
              `Decide whether the current artifact request depends on that context. If relevant and complete, do not search for the same facts again. If unrelated or additional live facts are needed, ignore/use it as appropriate and search normally.\n\n`
            : "") +
          `Research for this ${kind} request:\n${opts.artifactRequest.slice(0, 1500)}`,
      },
    ],
    webDepth,
    webEnabled: true,
    fileSearchEnabled,
    includeMcpTools: false,
    signal: opts.signal,
    disableThinking: true,
    generationOptions: {
      maxTokens: 256,
      temperature: 0.2,
    },
    onChunk: () => {
      /* research-only; discard acknowledgement */
    },
    onThinking: () => {},
    onToolStatus: opts.onStatus,
  };

  // No ask_followup here: this is a background grounding pass, and a popup
  // mid-generation is exactly the interruption the tool is meant to avoid.
  const tools = buildCloudChatTools({
    webEnabled: true,
    fileSearchEnabled,
    mcpEnabled: false,
    askFollowUpEnabled: false,
  });
  let messages = toCloudMessages(researchOpts.messages);
  const mustCallHint =
    "Call the web_search tool with concise keyword queries and depth (snippet|full|standard|deep) when you need live web facts. " +
    (fileSearchEnabled
      ? "Call search_knowledge_base only when the user clearly needs their local indexed files — never for general travel/web research. Use local_shell afterward to deep-read absolute paths when snippets are insufficient. "
      : "") +
    "Do not invent tool results.";
  messages = [
    messages[0]!,
    {
      role: "system",
      content: mustCallHint,
    },
    ...messages.slice(1),
  ];

  let webSearchResult: WebSearchResult | null = null;

  try {
    for (let round = 0; round < MAX_ARTIFACT_WEB_RESEARCH_ROUNDS; round++) {
      const decision = await new Promise<{
        content: string;
        tool_calls?: CloudToolCall[];
      }>((resolve, reject) => {
        let content = "";
        let settled = false;
        const settle = (fn: () => void) => {
          if (settled) return;
          settled = true;
          opts.signal?.removeEventListener("abort", onAbort);
          fn();
        };
        const onAbort = () => {
          settle(() => reject(new DOMException("Aborted", "AbortError")));
        };
        opts.signal?.addEventListener("abort", onAbort);
        if (opts.signal?.aborted) {
          onAbort();
          return;
        }

        streamChatByMode({
          messages,
          intent: "quick_chat",
          containsFileContext: false,
          signal: opts.signal,
          disableThinking: true,
          disableLocalFallback: true,
          tools,
          // Auto only — never force web_search or search_knowledge_base.
          tool_choice: "auto",
          generationOptions: researchOpts.generationOptions,
          onChunk: (chunk) => {
            content += chunk;
          },
          onThinking: () => {},
          onFinish: (meta) => {
            settle(() =>
              resolve({ content, tool_calls: meta?.tool_calls })
            );
          },
          onError: (err) => settle(() => reject(err)),
        });
      });

      if (!decision.tool_calls?.length) {
        break;
      }

      messages = [
        ...messages,
        {
          role: "assistant",
          content: decision.content || null,
          tool_calls: decision.tool_calls,
        },
      ];

      {
        const batch = await executeToolCallsParallel(
          decision.tool_calls,
          researchOpts,
          webSearchResult
        );
        webSearchResult = batch.webSearchResult;
        messages = [
          ...messages,
          ...decision.tool_calls.map((call, i) => ({
            role: "tool" as const,
            tool_call_id: call.id,
            name: call.function.name,
            content: batch.results[i]!.content,
          })),
        ];
      }

      // Encourage multi-facet research until the model stops or hits the round cap.
      if (webSearchResult && round + 1 < MAX_ARTIFACT_WEB_RESEARCH_ROUNDS) {
        const remaining = MAX_ARTIFACT_WEB_RESEARCH_ROUNDS - (round + 1);
        const localRoundHint = fileSearchEnabled
          ? " Call search_knowledge_base (parallel calls OK) only if a local-file facet is clearly needed; use local_shell to deep-read returned paths."
          : "";
        messages = [
          ...messages,
          {
            role: "user",
            content:
              `You have ~${remaining} search rounds left. ` +
              "If important facets are still missing (flights, dates, places, hours, prices, nature spots, transfers), " +
              "call web_search again with a NEW focused query (depth=snippet)." +
              localRoundHint +
              " Otherwise reply briefly that research is done.",
          },
        ];
      }
    }
  } finally {
    opts.onStatus?.(null);
  }

  return webSearchResult;
}

/**
 * Pre-stream prep: model calls render_chart with data; host builds fragments.
 * Returns the pool for catalog injection + post-save embedding.
 */
export async function runCloudArtifactChartPrep(opts: {
  artifactRequest: string;
  schemaId: string;
  /** Optional spreadsheet / research context the model may chart. */
  dataContext?: string;
  signal?: AbortSignal;
  onStatus?: (status: string | null) => void;
}): Promise<ChartPoolEntry[]> {
  const pool = new ArtifactChartPool(4);
  const kind =
    opts.schemaId === "presentation_synthesis"
      ? "presentation"
      : opts.schemaId === "html_synthesis"
        ? "webpage"
        : "artifact";

  const dataBlock = opts.dataContext?.trim()
    ? `\n\nData you may chart (use real numbers only):\n${opts.dataContext.trim().slice(0, 6000)}`
    : "";

  const prepOpts: CloudNativeToolLoopOptions = {
    messages: [
      {
        role: "system",
        content:
          `You prepare charts for a ${kind} the user will generate next. ` +
          "Call render_chart once per plot (max 4) with mixed chart_type (bar, pie, line, timeline, dual_line, grouped_bar), title, labels[], and values[]. " +
          "Include at least one line/timeline when data has dates. For pie with many categories the host uses a scroll legend — prefer bar for 9+ groups. " +
          "Do not make every chart a bar. For dual_line or grouped_bar pass series: [{name, values}, ...]. " +
          "Use only numbers from the user request or the supplied data context — do not invent live APIs. " +
          "After charts are registered, reply with a one-line acknowledgement — do not write the artifact HTML.",
      },
      {
        role: "system",
        content:
          "You MUST call render_chart at least once when the request needs a chart, dashboard, plot, or stats visualization. " +
          "Each call needs chart_type, title, labels (string array), and values (number array).",
      },
      {
        role: "user",
        content:
          `Prepare charts for this ${kind} request:\n${opts.artifactRequest.slice(0, 1500)}` +
          dataBlock,
      },
    ],
    webDepth: "snippets",
    webEnabled: false,
    fileSearchEnabled: false,
    includeMcpTools: false,
    chartEnabled: true,
    chartPool: pool,
    signal: opts.signal,
    disableThinking: true,
    generationOptions: {
      // Tool-call args include labels[]/values[] — 256 truncates and yields an empty pool.
      maxTokens: 4096,
      temperature: 0.2,
    },
    onChunk: () => {},
    onThinking: () => {},
    onToolStatus: opts.onStatus,
  };

  const tools = buildCloudChatTools({
    webEnabled: false,
    fileSearchEnabled: false,
    mcpEnabled: false,
    chartEnabled: true,
  });

  let messages = toCloudMessages(prepOpts.messages);

  try {
    for (let round = 0; round < MAX_CHART_PREP_ROUNDS; round++) {
      if (pool.length >= pool.maxCharts) break;

      const decision = await streamCloudRound(
        messages,
        tools,
        prepOpts,
        round === 0 && pool.length === 0
          ? { type: "function", function: { name: "render_chart" } }
          : "auto"
      );

      if (!decision.tool_calls?.length) break;

      messages = [
        ...messages,
        {
          role: "assistant",
          content: decision.content || null,
          tool_calls: decision.tool_calls,
        },
      ];

      {
        const batch = await executeToolCallsParallel(
          decision.tool_calls,
          prepOpts,
          null
        );
        messages = [
          ...messages,
          ...decision.tool_calls.map((call, i) => ({
            role: "tool" as const,
            tool_call_id: call.id,
            name: call.function.name,
            content: batch.results[i]!.content,
          })),
        ];
      }

      if (pool.length > 0 && round + 1 < MAX_CHART_PREP_ROUNDS) {
        const remaining = pool.maxCharts - pool.length;
        if (remaining <= 0) break;
        messages = [
          ...messages,
          {
            role: "user",
            content:
              `You can register ${remaining} more chart(s). ` +
              "If another distinct plot would help, call render_chart again with different data. " +
              "Otherwise reply briefly that charts are ready.",
          },
        ];
      }
    }
  } catch (err) {
    if (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    ) {
      throw err;
    }
    console.warn("Chart prep loop failed:", err);
  } finally {
    opts.onStatus?.(null);
  }

  return pool.list();
}
