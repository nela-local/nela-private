/**
 * OpenAI-compatible tool definitions for NELA Cloud.
 * Desktop is the tool host — the API only forwards these to OpenRouter.
 */

import type { CloudToolDefinition } from "../../types";

export const WEB_SEARCH_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "web_search",
    description:
      "Search the live public web (Tavily). Call this ONLY when you need current or external facts (news, prices, sports, flights, docs, travel). " +
      "Do not call it for documents the user already attached to this message. " +
      "Pass a short keyword query (never the full user prompt) and a depth that matches how thorough the answer needs to be. " +
      "Follow-ups must stay on the prior topic (include place/product/entity from earlier turns).",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Concise search query (keywords, not a full sentence)",
        },
        depth: {
          type: "string",
          enum: ["snippet", "full", "standard", "deep"],
          description:
            "snippet = fast Tavily lookup (prefer this); " +
            "full = slower single search with more chunks; " +
            "standard = multi-facet research (several searches); " +
            "deep = exhaustive multi-facet research (slowest)",
        },
        time_range: {
          type: "string",
          enum: ["day", "week", "month", "year"],
          description:
            "Optional recency filter. Use it for time-sensitive questions (latest earnings, news, prices) so results are not stale older-year pages. " +
            "Omit for timeless or historical questions.",
        },
        site: {
          type: "string",
          description:
            "Optional domain to restrict the search to (e.g. sec.gov, investor.jpmorganchase.com) when you need a primary source",
        },
      },
      required: ["query", "depth"],
    },
  },
};

export const WEB_EXTRACT_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "web_extract",
    description:
      "Read the full content of specific web pages (Tavily Extract). Use AFTER web_search when a result looks promising but its excerpt is not enough — pass the exact URLs you want to read in depth. " +
      "Up to 5 URLs per call. Use depth 'advanced' when the page likely contains data tables or embedded content you need.",
    parameters: {
      type: "object",
      properties: {
        urls: {
          type: "array",
          items: { type: "string" },
          description: "Up to 5 http(s) URLs to read in full",
        },
        query: {
          type: "string",
          description:
            "Optional: what you are looking for — extracted content is reranked against this",
        },
        depth: {
          type: "string",
          enum: ["basic", "advanced"],
          description: "advanced = retrieves tables and embedded content",
        },
      },
      required: ["urls"],
    },
  },
};

/** Local Doc Graph / knowledge-base search (structural + hybrid BM25/vector). */
export const SEARCH_KNOWLEDGE_BASE_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "search_knowledge_base",
    description:
      "Searches the user's indexed local document graph (doc_graph) for relevant slides, sections, spreadsheets, notes, and files. " +
      "Uses hybrid BM25 + dense vector embeddings over a structural knowledge graph, then expands hits into Markdown chunk windows with source file paths. " +
      "Prefer a higher top_k (20–40) so graph/vector retrieval can surface multiple related chunks before expansion — low top_k under-uses the embedding graph. " +
      "You may emit multiple search_knowledge_base calls in the same turn for different facets — they run in parallel. " +
      "Call this only for the user's indexed library when they did not already attach the relevant files. " +
      "Do NOT call this when the needed documents are already attached to the current message. Do NOT use this for live public-web facts. " +
      "After results, cite matched files with inline [n] markers (clickable in the UI).",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "The search query, keyphrase, or document type (e.g., 'Q3 ARR growth', 'resume', 'system architecture', 'tax statement').",
        },
        top_k: {
          type: "integer",
          description:
            "Candidate hits before graph expansion. Default 25. Prefer 25–40 for synthesis/multi-doc answers (graph + vector embeddings benefit from a wider pool). Use 10–15 only for pinpoint lookups. Max 50.",
          default: 25,
          minimum: 1,
          maximum: 50,
        },
      },
      required: ["query"],
    },
  },
};

/** @deprecated Use SEARCH_KNOWLEDGE_BASE_TOOL */
export const FILE_SEARCH_TOOL = SEARCH_KNOWLEDGE_BASE_TOOL;

/**
 * Allowlisted local shell for reading files the knowledge base already surfaced.
 * Gated with fileSearchEnabled (same as search_knowledge_base).
 */
export const LOCAL_SHELL_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "local_shell",
    description:
      "Run a single allowlisted read-only command on the user's machine to inspect files after search_knowledge_base returns absolute paths. " +
      "Allowed programs only: ls, cat, head, tail, wc, grep, rg, find (find without -exec/-delete). " +
      "Pass argv as a JSON array of strings — never a shell string, pipes, redirects, or bash/sh -c. " +
      "Typical flow: search_knowledge_base → then local_shell with cat/head/grep on the absolute path. " +
      "Do NOT use for write/delete/network. Do NOT invent paths — use paths from tool results or the user. " +
      "NOT for creating Excel/Python workbooks — that is run_xlsx_python (openpyxl on NELA Cloud). local_shell cannot run python/pip.",
    parameters: {
      type: "object",
      properties: {
        argv: {
          type: "array",
          description:
            'Argv array, e.g. ["cat","/home/user/Documents/notes.txt"] or ["head","-n","40","/abs/path"].',
          items: { type: "string" },
          minItems: 1,
        },
        cwd: {
          type: "string",
          description:
            "Optional working directory for relative paths. Prefer absolute paths in argv instead.",
        },
      },
      required: ["argv"],
    },
  },
};

/** MCP / native artifact writers exposed as OpenAI tools (executed on desktop). */
export const MCP_SPREADSHEET_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "generate_spreadsheet",
    description:
      "Create a simple tabular Excel workbook (.xlsx) from sheets[{name,headers,rows}]. " +
      "Prefer run_xlsx_python for analyst-quality / color-coded / titled financial workbooks (titles, font sizes, merges, legends). " +
      "Use this for plain tables, CSV salvage, or when openpyxl is unnecessary. " +
      "Do NOT use generate_html for Excel. Do NOT paste CSV into chat.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description:
            "Short workbook title / download filename stem (e.g. 'Andaman 5-Day Trip'). Never paste the user's full prompt.",
        },
        output_name: {
          type: "string",
          description: "Same as title — short file stem, no extension",
        },
        sheets: {
          type: "array",
          description:
            "One or more worksheets. Use multiple entries for distinct tables — never cram unrelated data into one sheet. Add a Legend sheet when using colors.",
          items: {
            type: "object",
            properties: {
              name: {
                type: "string",
                description: "Excel tab name (≤31 characters)",
              },
              headers: {
                type: "array",
                items: { type: "string" },
              },
              rows: {
                type: "array",
                items: { type: "array", items: { type: "string" } },
                description:
                  "Data rows. Use Excel formulas as strings starting with = (e.g. =B5-C5). Prefer formulas for change columns.",
              },
              cell_fills: {
                type: "object",
                description:
                  'Sparse background colors. Keys: "row:col" or A1. Values: #RRGGBB (also accepts rgb()). ' +
                  "Palette: #1F3864 title/header, #8EA9DB section, #E8F5E9 positive, #FFEBEE negative, #FFF3E0 warning.",
                additionalProperties: { type: "string" },
              },
              cell_fonts: {
                type: "object",
                description:
                  'Sparse font colors. Keys like cell_fills. Use #0000FF for hardcoded inputs, #FFFFFF on dark headers, #008000 for cross-sheet links.',
                additionalProperties: { type: "string" },
              },
            },
            required: ["name", "headers", "rows"],
          },
        },
      },
      required: ["sheets"],
      additionalProperties: true,
    },
  },
};

/** Constrained openpyxl sandbox for Claude-style rich workbooks. */
export const MCP_XLSX_PYTHON_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "run_xlsx_python",
    description:
      "Create a rich downloadable Excel workbook via openpyxl Python. " +
      "This IS the Python sandbox — code runs on NELA Cloud (openpyxl + pandas preinstalled, LibreOffice recalculates formulas); the desktop only saves the .xlsx. " +
      "Do NOT claim Python is unavailable; do NOT use local_shell or generate_html as a substitute. " +
      "PREFERRED for color-coded financial models, titled sheets, mixed font sizes, merges, legends, and narrative cells. " +
      "Numbers: round all numeric values to 2 decimal places and set cell number_format to '0.00' or '#,##0.00' " +
      "(percentages '0.00%') unless the user explicitly asks for a different precision. " +
      "Pass a complete Python script that builds a Workbook and saves with wb.save(os.environ['NELA_XLSX_OUT']). " +
      "Do not pip install. No network/shell inside the script. " +
      "If the tool returns formula_errors, fix them and call again. Follow the Excel skill.",
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          description:
            "Full Python script using openpyxl. Must save to os.environ['NELA_XLSX_OUT']. " +
            "Round numbers to 2 decimal places and apply number_format '0.00' / '#,##0.00' unless the user asked otherwise.",
        },
        output_name: {
          type: "string",
          description: "Short filename stem without extension",
        },
      },
      required: ["code"],
      additionalProperties: true,
    },
  },
};

export const MCP_PRESENTATION_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "generate_presentation",
    description:
      "Create a presentation / slide deck on the user's device. Prefer passing a complete self-contained HTML document in `html` (light, readable design with detailed plain-language slide copy for non-tech users). " +
      "Use light backgrounds (white/cream) with dark text unless the user asks for dark mode. Alternatively pass structured `slides` for the legacy template renderer. Honor the user's exact topic.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        theme: {
          type: "string",
          description:
            "Prefer light themes: minimal, academic, corporate. Use midnight/cyber/neon only if the user asks for dark mode.",
        },
        output_name: { type: "string" },
        html: {
          type: "string",
          description:
            "Full self-contained HTML presentation (preferred). Light backgrounds, dark text, substantial slide copy — not sparse titles.",
        },
        slides: {
          type: "array",
          items: { type: "object" },
          description: "Legacy structured slide plan (only if html is omitted)",
        },
      },
      additionalProperties: true,
    },
  },
};

export const MCP_EDIT_PRESENTATION_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "edit_presentation",
    description:
      "Edit an existing NELA slide deck without rebuilding it. Pass the html path from the last generate_presentation result and a short list of ops. " +
      "Slide numbers are 1-based. Ops: set_text (slide, find, replace), replace_slide (slide, html), insert_slide (after, html or title+bullets; after 0 inserts at the start), delete_slide (slide), move_slide (from, to). " +
      "The host keeps every other slide, updates the preview, and writes a .pptx you can share. Do not call generate_presentation again for a follow-up edit.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Absolute path of the current deck .html from the previous tool result.",
        },
        ops: {
          type: "array",
          description: "Ordered slide edits. Only the slides named here change.",
          items: { type: "object" },
        },
      },
      required: ["path", "ops"],
      additionalProperties: true,
    },
  },
};

export const MCP_HTML_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "generate_html",
    description:
      "Create an HTML page or interactive dashboard on the user's device (web page / charts UI). " +
      "NEVER use this for Excel, .xlsx, spreadsheet, workbook, or “color-coded Excel” requests — those MUST use run_xlsx_python (rich) or generate_spreadsheet (simple tables). " +
      "Styled HTML tables are not Excel files and cannot be downloaded as .xlsx. " +
      "Never claim Python is unavailable as a reason to emit HTML instead of calling run_xlsx_python. " +
      "Prefer a light readable design. For dashboards: pass compact freeform `html` with <div data-nela-chart=\"nela-chart:N\"></div> markers " +
      "from prior render_chart calls, OR structured `sections`. Keep HTML under ~100KB — summarize tables, do not dump full ledgers. " +
      "Do not invent Chart.js.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" },
        theme: {
          type: "string",
          description:
            "Prefer light themes: minimal, corporate, paper, academic. Dark themes only if requested.",
        },
        html: {
          type: "string",
          description:
            "Optional full HTML document (preferred for custom dashboards). Keep compact; use nela-chart markers for plots.",
        },
        sections: {
          type: "array",
          description: "Optional structured sections when not passing html.",
          items: { type: "object" },
        },
        pages: {
          type: "array",
          description: "Deprecated alias for sections.",
          items: { type: "object" },
        },
      },
      additionalProperties: true,
    },
  },
};

/**
 * Host-rendered chart for HTML / PPT artifacts.
 * Pass data only — the desktop builds a reliable ECharts fragment.
 * Embed the returned token (nela-chart:N) in the page; do not invent Chart.js.
 */
export const RENDER_CHART_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "render_chart",
    description:
      "Generate a reliable interactive ECharts chart on the desktop from structured data. " +
      "Call this for every plot in HTML/PPT dashboards — do NOT write Chart.js, Plotly, or hand-rolled echarts.init. " +
      "Returns a short token like nela-chart:0 to place in your HTML as <div data-nela-chart=\"nela-chart:0\"></div>. " +
      "Use only numbers/categories you already know from the conversation or research.",
    parameters: {
      type: "object",
      properties: {
        chart_type: {
          type: "string",
          enum: ["bar", "pie", "line", "timeline", "dual_line", "grouped_bar"],
          description:
            "bar = ranking, pie = share, line/timeline = trend, dual_line = two measures, grouped_bar = side-by-side",
        },
        title: {
          type: "string",
          description: "Short chart title",
        },
        labels: {
          type: "array",
          items: { type: "string" },
          description: "Category labels (same length as values)",
        },
        values: {
          type: "array",
          items: { type: "number" },
          description: "Numeric series aligned with labels",
        },
        series: {
          type: "array",
          description: "Optional extra series for dual_line / grouped_bar (each aligned with labels)",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              values: { type: "array", items: { type: "number" } },
            },
          },
        },
        theme: {
          type: "string",
          description: "Optional palette hint (aurora, corporate, midnight, …)",
        },
      },
      required: ["chart_type", "title", "labels", "values"],
    },
  },
};

/** Run a multi-step computer-use goal via the jev-agent sidecar. */
export const COMPUTER_GOAL_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "computer_goal",
    description:
      "Control the user's computer to accomplish a concrete goal. " +
      "Websites open in the user's Chrome via Browser Harness (indexed DOM clicks/typing — not a separate Chromium). " +
      "Also supports desktop apps, local files (PDF viewer), and shell. " +
      "Use when the user asks you to open sites, click UI, type into apps, open local files " +
      "in system apps, or otherwise operate the machine — not for answering from knowledge alone. " +
      "When opening a local file, put the absolute path from search_knowledge_base in the goal. " +
      "The user must approve before actions run. Prefer a short, specific goal string.",
    parameters: {
      type: "object",
      properties: {
        goal: {
          type: "string",
          description:
            "Clear instruction with absolute paths when opening local files, " +
            "e.g. 'Open /home/user/docs/resume.pdf in the system PDF viewer' or " +
            "'Open https://en.wikipedia.org and find Gödel'",
        },
      },
      required: ["goal"],
    },
  },
};

/** Persist a durable user fact into on-device temporal memory. */
export const REMEMBER_USER_FACT_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "remember_user_fact",
    description:
      "Save a durable fact about the user to on-device memory when they clearly state or strongly imply something lasting " +
      "(employer, role, name, preferences, location, tools they use). " +
      "Examples: 'my manager at Morgan Stanley…' → employer=Morgan Stanley; 'I prefer dark mode' → ui_theme=dark. " +
      "Call this only when the fact is specific and likely useful later — not for one-off questions or temporary context. " +
      "Do not ask permission; just save quietly and continue answering. Prefer short snake_case predicates.",
    parameters: {
      type: "object",
      properties: {
        predicate: {
          type: "string",
          description:
            "Short category key, e.g. employer, job_role, display_name, ui_theme, preferred_language",
        },
        fact_value: {
          type: "string",
          description: "The value to remember, e.g. Morgan Stanley, software engineer intern",
        },
        subject: {
          type: "string",
          description: "Usually 'user' (default)",
        },
        context_condition: {
          type: "string",
          description: "Optional scope, e.g. 'at work' — omit for global facts",
        },
        reason: {
          type: "string",
          description: "Brief why this is durable/valid (for logs; not shown to user)",
        },
      },
      required: ["predicate", "fact_value"],
    },
  },
};

/** Sparse clarification popup — at most once per turn; host enforces limits. */
export const ASK_FOLLOWUP_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "ask_followup",
    description:
      "Ask the user a short clarifying question in a popup when required facts are missing " +
      "(corrected numbers, which file to attach, ambiguous target). Use RARELY — at most once per turn, " +
      "max 3 questions. Never for chit-chat or style preferences you can apply safely. " +
      "Prefer one combined question. Do not invent missing data.",
    parameters: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Short modal title explaining why you need input",
        },
        questions: {
          type: "array",
          description: "1–3 questions (prefer one)",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              prompt: { type: "string" },
              input_type: {
                type: "string",
                description: "text | textarea | choice",
              },
              choices: {
                type: "array",
                items: { type: "string" },
              },
            },
            required: ["prompt"],
          },
        },
        allow_attachments: {
          type: "boolean",
          description: "Let the user attach or paste files with their answers",
        },
      },
      required: ["reason", "questions"],
    },
  },
};

export const MCP_CLOUD_TOOLS: CloudToolDefinition[] = [
  MCP_XLSX_PYTHON_TOOL,
  MCP_SPREADSHEET_TOOL,
  MCP_PRESENTATION_TOOL,
  MCP_EDIT_PRESENTATION_TOOL,
  MCP_HTML_TOOL,
];

/** Desktop-hosted Gmail send — host always confirms before the API call. */
export const GMAIL_SEND_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "gmail_send",
    description:
      "Compose an email to send from the user's connected Gmail account. " +
      "The user MUST confirm the draft in the NELA app before anything is sent. " +
      "Never claim the email was sent until the tool result has sent=true. " +
      "Use only when the user asked you to email someone. Plain text only. " +
      "Do not add a NELA logo or “sent using nela” line — NELA appends that footer.",
    parameters: {
      type: "object",
      properties: {
        to: {
          type: "array",
          items: { type: "string" },
          description:
            "To addresses. Put every recipient here — an array of emails, or one comma-separated string.",
        },
        cc: {
          type: "array",
          items: { type: "string" },
          description: "Optional CC addresses",
        },
        bcc: {
          type: "array",
          items: { type: "string" },
          description: "Optional BCC addresses",
        },
        subject: {
          type: "string",
          description: "Email subject line",
        },
        body: {
          type: "string",
          description: "Plain-text email body",
        },
      },
      required: ["to", "subject", "body"],
    },
  },
};

/** Desktop-hosted Gmail read — host always confirms before fetching mail. */
export const GMAIL_READ_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "gmail_read",
    description:
      "Fetch recent messages from the user's connected Gmail inbox so you can summarize or answer questions about them. " +
      "The user MUST approve each read in the NELA app before any message content is fetched. " +
      "Use when the user asks about their latest email, inbox, or to summarize mail. " +
      "Default to max_results=1 for “latest email”. Never invent email content — only use the tool result. " +
      "If ok=false or needsReauth=true, tell the user to reconnect Gmail with read permission.",
    parameters: {
      type: "object",
      properties: {
        max_results: {
          type: "number",
          description: "How many recent messages to fetch (1–5). Default 1.",
        },
        query: {
          type: "string",
          description:
            "Optional Gmail search query (same syntax as Gmail search). Default in:inbox.",
        },
        purpose: {
          type: "string",
          description:
            "Short plain-language reason shown on the allow card (e.g. “Summarize your latest email”).",
        },
      },
      required: [],
    },
  },
};

/** Desktop-hosted Telegram send — host always confirms before the API call. */
export const TELEGRAM_SEND_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "telegram_send",
    description:
      "Compose a Telegram message to send from the user's connected Telegram account. " +
      "The user MUST confirm the draft in the NELA app before anything is sent. " +
      "Never claim the message was sent until the tool result has sent=true. " +
      "Use only when the user asked you to message someone on Telegram. " +
      "Put the chat in `to` as the display name from telegram_read (the name shown in the chat list). " +
      "Use @username only if that is all you have.",
    parameters: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description:
            "Chat to message: the name shown in Telegram (saved/contact name), or @username if that is all you have.",
        },
        body: {
          type: "string",
          description: "Plain-text message body",
        },
      },
      required: ["to", "body"],
    },
  },
};

/** Desktop-hosted Telegram read — host always confirms before fetching chats. */
export const TELEGRAM_READ_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "telegram_read",
    description:
      "Read Telegram chats from the user's connected account. " +
      "The user MUST approve each read in the NELA app before any message content is fetched. " +
      "For “what’s new / latest chats”, omit `chat` (lists recent chats by display name, default 5, max 10). " +
      "For history or “what did X say”, set `chat` to the saved name from the chat list and max_results 5–20 (default 10). " +
      "When sending later, use the display `chat` name from this result, not @username unless that is all you have. " +
      "Never invent Telegram content — only use the tool result.",
    parameters: {
      type: "object",
      properties: {
        chat: {
          type: "string",
          description:
            "Saved chat name as shown in Telegram, or @username. Omit to list recent chats.",
        },
        max_results: {
          type: "number",
          description:
            "With chat: how many recent messages (1–20, default 10). Without chat: how many recent chats (1–10, default 5).",
        },
        purpose: {
          type: "string",
          description:
            "Short plain-language reason shown on the allow card.",
        },
      },
      required: [],
    },
  },
};

/** Search Google Drive — returns names, links, and metadata (confirm before run). */
export const DRIVE_SEARCH_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "drive_search",
    description:
      "Search the user's connected Google Drive for files by name or content. " +
      "Returns file names, open links (webViewLink), mime types, and modified times. " +
      "The user must approve the search in NELA before it runs. " +
      "Use when the user asks to find, locate, or link a Drive file. " +
      "Always include webViewLink in your reply when present. Never invent Drive files.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search text (file name or keywords inside the file).",
        },
        max_results: {
          type: "number",
          description: "How many results to return (1–10). Default 5.",
        },
        purpose: {
          type: "string",
          description:
            "Short reason shown on the allow card (e.g. “Find your Q3 budget spreadsheet”).",
        },
      },
      required: ["query"],
    },
  },
};

/** List recently modified Google Drive files. */
export const DRIVE_LIST_RECENT_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "drive_list_recent",
    description:
      "List the user's recently modified Google Drive files with open links. " +
      "The user must approve the request in NELA. " +
      "Use for “what did I work on lately”, “recent Drive files”, etc.",
    parameters: {
      type: "object",
      properties: {
        max_results: {
          type: "number",
          description: "How many recent files (1–10). Default 5.",
        },
        purpose: {
          type: "string",
          description: "Short reason shown on the allow card.",
        },
      },
      required: [],
    },
  },
};

/** Open / summarize one Drive file (metadata + truncated text when available). */
export const DRIVE_GET_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "drive_get",
    description:
      "Fetch one Google Drive file by id: open link, metadata, and truncated text when extractable " +
      "(Google Docs/Sheets, PDFs with selectable text, and plain-text files). Use after drive_search / drive_list_recent when the user " +
      "wants a summary or details. The user must approve each fetch. " +
      "Always cite webViewLink. If text is missing (scanned-image PDFs / binary), say so and still share the link.",
    parameters: {
      type: "object",
      properties: {
        file_id: {
          type: "string",
          description: "Drive file id from a previous search/recent result.",
        },
        purpose: {
          type: "string",
          description:
            "Short reason shown on the allow card (e.g. “Summarize Project Plan.pdf”).",
        },
      },
      required: ["file_id"],
    },
  },
};

/** Read-only TallyPrime status (no confirm needed). */
export const TALLY_STATUS_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_status",
    description:
      "Check whether TallyPrime is connected in NELA (localhost XML HTTP). Returns host, port, company, and last error. Call before other tally_* tools if unsure.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
};

export const TALLY_LIST_LEDGERS_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_list_ledgers",
    description:
      "Export ledgers from the connected Tally company (read-only). Optional group/parent filter (e.g. Sundry Debtors). User must approve each export. Use for balances and dashboard KPIs.",
    parameters: {
      type: "object",
      properties: {
        group: {
          type: "string",
          description: "Parent group name (CHILD OF), e.g. Sundry Debtors.",
        },
        max_rows: {
          type: "integer",
          description: "Max ledgers to return (1–200, default 100).",
        },
        purpose: {
          type: "string",
          description: "Short reason shown on the allow card.",
        },
      },
      required: [],
    },
  },
};

export const TALLY_TRIAL_BALANCE_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_trial_balance",
    description:
      "Export Trial Balance from Tally (read-only). Optional from_date / to_date (Tally date strings). User must approve. Good for overview dashboards.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "Period start (e.g. 1-Apr-2026)." },
        to_date: { type: "string", description: "Period end." },
        max_rows: { type: "integer", description: "Max rows (1–200)." },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_BALANCE_SHEET_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_balance_sheet",
    description:
      "Export the Balance Sheet from Tally (read-only). Use when the user asks for the balance sheet, assets, liabilities, or what the business owns and owes. Optional from_date / to_date. User must approve. Never invent figures.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "Period start (e.g. 1-Apr-2026)." },
        to_date: { type: "string", description: "Period end." },
        max_rows: { type: "integer", description: "Max rows (1–200)." },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_PROFIT_AND_LOSS_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_profit_and_loss",
    description:
      "Export Profit and Loss from Tally (read-only). Use when the user asks if the business is profitable, about profit, loss, or P&L — even if they do not say Tally. Optional from_date / to_date. User must approve. Never invent figures.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "Period start (e.g. 1-Apr-2026)." },
        to_date: { type: "string", description: "Period end." },
        max_rows: { type: "integer", description: "Max rows (1–200)." },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_DAYBOOK_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_daybook",
    description:
      "Export Day Book vouchers from Tally (read-only) for a date range. Optional voucher_type filter. Capped rows. User must approve.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string" },
        to_date: { type: "string" },
        voucher_type: {
          type: "string",
          description: "e.g. Sales, Purchase, Payment, Receipt.",
        },
        max_rows: { type: "integer", description: "Max vouchers (1–100)." },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_OUTSTANDING_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_outstanding",
    description:
      "Export receivables (Sundry Debtors) and payables (Sundry Creditors) ledger balances from Tally (read-only). Ideal for outstanding / aging-style dashboards. User must approve.",
    parameters: {
      type: "object",
      properties: {
        max_rows: {
          type: "integer",
          description: "Max ledgers per side (1–100).",
        },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_SALES_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_sales",
    description:
      "Export Sales vouchers from Tally (read-only) for a date range. Summary includes complete by-day, by-month, and by-party totals plus export vs domestic splits from Sales / Sales - Export ledgers. Voucher rows may be capped; summary totals cover the full filtered period. User must approve. Prefer tally_live_dashboard with focus=sales for charts. " +
      "For a standard future-year forecast, call tally_sales_projection. If the question is a slice this summary can support, use these complete totals in later analysis.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string" },
        to_date: { type: "string" },
        max_rows: { type: "integer", description: "Max vouchers (1–200)." },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_SALES_PROJECTION_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_sales_projection",
    description:
      "Project future sales from past Tally sales (read-only). Use for projection, forecast, outlook, expectation, or future-year sales questions, including “what is my projection into 2027” and “international/export sales for 2027”. " +
      "Call with target_year. For international, export, overseas, or foreign sales, set segment=export. For domestic sales, set segment=domestic. Otherwise omit segment or use all. " +
      "The host reads the full sales history, splits Sales - Export invoices, and returns projected figures plus a required disclaimer. Repeat that disclaimer in the answer. Never invent projected numbers. " +
      "If this tool cannot express the requested slice, call other Tally tools for the missing history and analyze those complete summary figures. Do not stop at “not possible” while the books still have the underlying data.",
    parameters: {
      type: "object",
      properties: {
        target_year: {
          type: "integer",
          description:
            "Calendar year to project, e.g. 2027. Read this from the user's question.",
        },
        from_date: { type: "string", description: "Optional history start." },
        to_date: { type: "string", description: "Optional history end." },
        segment: {
          type: "string",
          description:
            "all | export | domestic. Use export for international, overseas, or foreign sales.",
        },
        purpose: { type: "string" },
      },
      required: ["target_year"],
    },
  },
};

export const TALLY_CASH_BANK_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_cash_bank",
    description:
      "Export Cash-in-Hand and Bank Accounts ledger balances plus Payment/Receipt/Contra movement from Tally (read-only). User must approve. Prefer tally_live_dashboard with focus=cash_bank for charts.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "Period for movement series." },
        to_date: { type: "string" },
        max_rows: { type: "integer", description: "Max ledgers / movement rows." },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_LIVE_DASHBOARD_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_live_dashboard",
    description:
      "Open a LIVE Tally dashboard artifact in NELA (KPIs + pie/bar/line charts that Refresh from Tally via the host). " +
      "DEFAULT for any visualization / dashboard / report about Tally — do NOT bake voucher tables into generate_html. " +
      "Tabs: Day Book, Sales, Cash & Bank, Outstanding, Trial Balance. Pick focus to open the right tab. " +
      "Only use tally_* + render_chart for explicitly custom chart layouts.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Dashboard title" },
        from_date: {
          type: "string",
          description: "Default from date (YYYY-MM-DD or YYYYMMDD)",
        },
        to_date: {
          type: "string",
          description: "Default to date (YYYY-MM-DD or YYYYMMDD)",
        },
        focus: {
          type: "string",
          enum: ["daybook", "outstanding", "trial_balance", "sales", "cash_bank"],
          description: "Initial report tab",
        },
        purpose: { type: "string" },
      },
      required: [],
    },
  },
};

export const TALLY_EXPORT_EXCEL_TOOL: CloudToolDefinition = {
  type: "function",
  function: {
    name: "tally_export_excel",
    description:
      "Export Tally data to a downloadable Excel (.xlsx) workbook on the user's device. " +
      "Prefer this for any export / Excel / spreadsheet / pivot / download request about Tally. " +
      "Host fetches Tally and builds sheets — do NOT pass large row arrays via generate_spreadsheet. " +
      "If the user attaches an example Excel and asks for Tally data in the same format, set match_template=true " +
      "and template_path to that file's absolute path (or omit path to use the attached spreadsheet). " +
      "Always pass column_map (example header → Tally field). There is no automatic header guessing. " +
      "Use tally_live_dashboard for in-app charts; use other tally_* tools for short Q&A.",
    parameters: {
      type: "object",
      properties: {
        report: {
          type: "string",
          enum: [
            "daybook",
            "trial_balance",
            "balance_sheet",
            "profit_and_loss",
            "outstanding",
            "ledgers",
          ],
          description: "Which Tally report to export.",
        },
        from_date: { type: "string", description: "Period start for daybook/trial_balance/balance_sheet/profit_and_loss." },
        to_date: { type: "string", description: "Period end for daybook/trial_balance/balance_sheet/profit_and_loss." },
        voucher_type: {
          type: "string",
          description: "Optional day-book voucher filter (Sales, Purchase, …).",
        },
        group: {
          type: "string",
          description: "Optional ledger parent group (for ledgers report).",
        },
        title: {
          type: "string",
          description: "Short workbook filename stem (not the full user prompt).",
        },
        match_template: {
          type: "boolean",
          description:
            "Match an example Excel's column headers/layout. Set true when the user attaches a sample and wants the same format.",
        },
        template_path: {
          type: "string",
          description:
            "Absolute path to the example .xlsx/.xls/.csv. Prefer paths listed in the system note for attached spreadsheets.",
        },
        template_headers: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional explicit header row if you already know the example columns (skips reading the file).",
        },
        column_map: {
          type: "object",
          description:
            "Required when match_template is true. Map each example header to a Tally field. " +
            "daybook: date,month,voucherType,party,amount,narration; " +
            "trial_balance: name,debit,credit,net,parent; " +
            "balance_sheet / profit_and_loss: name,amount,subAmount; " +
            "outstanding: side,name,parent,balance; " +
            "ledgers: name,parent,closingBalance. " +
            'Example: {"Party Name":"party","Amt":"amount"}. No automatic synonym matching.',
          additionalProperties: { type: "string" },
        },
        pivot: {
          type: "object",
          description:
            "Optional crosstab. Omit for defaults (skipped when matching a template unless you pass pivot). " +
            "Fields depend on report: daybook(date,month,voucherType,party,amount); " +
            "trial_balance(name,debit,credit,net); balance_sheet/profit_and_loss(name,amount); " +
            "outstanding(side,name,parent,balance); " +
            "ledgers(name,parent,closingBalance).",
          properties: {
            rows: { type: "string" },
            columns: { type: "string", description: "Optional column dimension." },
            values: { type: "string" },
            aggregation: {
              type: "string",
              enum: ["sum", "count", "avg"],
              description: "Default sum.",
            },
          },
          required: ["rows", "values"],
        },
        include_raw: {
          type: "boolean",
          description:
            "Include flat Raw sheet. Default true for normal exports; default false when match_template.",
        },
        max_rows: {
          type: "integer",
          description: "Export row cap (1–2000, default 2000).",
        },
        purpose: { type: "string" },
      },
      required: ["report"],
    },
  },
};

export function buildCloudChatTools(options?: {
  webEnabled?: boolean;
  fileSearchEnabled?: boolean;
  mcpEnabled?: boolean;
  /** Host-rendered charts for HTML/PPT (default false). */
  chartEnabled?: boolean;
  /** Sparse user clarification popup (default true for chat tool loops). */
  askFollowUpEnabled?: boolean;
  /** Gmail compose/send when the user has connected Gmail. */
  gmailEnabled?: boolean;
  /** Telegram send/read when the user has connected Telegram. */
  telegramEnabled?: boolean;
  /** Google Drive search/recent/get when Drive is connected. */
  driveEnabled?: boolean;
  /** TallyPrime read-only tools when connected. */
  tallyEnabled?: boolean;
  /** Computer Use (jev-agent) multi-step desktop/browser control. */
  computerUseEnabled?: boolean;
}): CloudToolDefinition[] {
  const tools: CloudToolDefinition[] = [REMEMBER_USER_FACT_TOOL];
  if (options?.computerUseEnabled) tools.push(COMPUTER_GOAL_TOOL);
  if (options?.webEnabled) tools.push(WEB_SEARCH_TOOL, WEB_EXTRACT_TOOL);
  if (options?.fileSearchEnabled) {
    tools.push(SEARCH_KNOWLEDGE_BASE_TOOL, LOCAL_SHELL_TOOL);
  }
  if (options?.chartEnabled) tools.push(RENDER_CHART_TOOL);
  if (options?.mcpEnabled) tools.push(...MCP_CLOUD_TOOLS);
  if (options?.askFollowUpEnabled !== false) tools.push(ASK_FOLLOWUP_TOOL);
  if (options?.gmailEnabled) {
    tools.push(GMAIL_SEND_TOOL, GMAIL_READ_TOOL);
  }
  if (options?.telegramEnabled) {
    tools.push(TELEGRAM_SEND_TOOL, TELEGRAM_READ_TOOL);
  }
  if (options?.driveEnabled) {
    tools.push(DRIVE_SEARCH_TOOL, DRIVE_LIST_RECENT_TOOL, DRIVE_GET_TOOL);
  }
  if (options?.tallyEnabled) {
    tools.push(
      TALLY_STATUS_TOOL,
      TALLY_LIST_LEDGERS_TOOL,
      TALLY_TRIAL_BALANCE_TOOL,
      TALLY_BALANCE_SHEET_TOOL,
      TALLY_PROFIT_AND_LOSS_TOOL,
      TALLY_DAYBOOK_TOOL,
      TALLY_OUTSTANDING_TOOL,
      TALLY_SALES_TOOL,
      TALLY_SALES_PROJECTION_TOOL,
      TALLY_CASH_BANK_TOOL,
      TALLY_LIVE_DASHBOARD_TOOL,
      TALLY_EXPORT_EXCEL_TOOL
    );
  }
  return tools;
}

/** @deprecated Prefer buildCloudChatTools — kept for call-site compatibility. */
export function cloudToolsForChat(options?: {
  webEnabled?: boolean;
  mcpEnabled?: boolean;
  fileSearchEnabled?: boolean;
}): CloudToolDefinition[] {
  return buildCloudChatTools({
    webEnabled: Boolean(options?.webEnabled),
    fileSearchEnabled: Boolean(options?.fileSearchEnabled),
    mcpEnabled: options?.mcpEnabled !== false,
  });
}

export function cloudToolsWebOnly(fileSearchEnabled = false): CloudToolDefinition[] {
  return buildCloudChatTools({
    webEnabled: true,
    fileSearchEnabled,
    mcpEnabled: false,
  });
}

export function cloudToolsWebAndMcp(fileSearchEnabled = false): CloudToolDefinition[] {
  return buildCloudChatTools({
    webEnabled: true,
    fileSearchEnabled,
    mcpEnabled: true,
  });
}
