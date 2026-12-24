import readline from "node:readline";
import { scoreCandidate, type ScoreRequest } from "./score.js";

const MAX_LINE = 2_000_000;
const MIN_NODE = 20;

if (Number(process.versions.node.split(".")[0]) < MIN_NODE) {
  process.stderr.write(`NELA validator requires Node.js ${MIN_NODE} or newer. Found ${process.versions.node}\n`);
  process.stdout.write(JSON.stringify({
    request_id: null,
    ok: false,
    infrastructure_error: { code: "UNSUPPORTED_NODE", message: `Node ${process.versions.node} is below ${MIN_NODE}` },
  }) + "\n");
  process.exit(2);
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  process.stdout.write(JSON.stringify(handleLine(line)) + "\n");
});

function handleLine(line: string): Record<string, unknown> {
  if (line.length > MAX_LINE) {
    return fail(null, "INPUT_TOO_LARGE", `Line exceeds ${MAX_LINE} characters`);
  }
  let request: Record<string, unknown>;
  try {
    request = JSON.parse(line) as Record<string, unknown>;
  } catch (error) {
    return fail(null, "BAD_REQUEST", error instanceof Error ? error.message : "Request is not JSON");
  }
  const requestId = typeof request.request_id === "string" ? request.request_id : null;
  if (typeof request.candidate !== "string") {
    return fail(requestId, "BAD_REQUEST", "candidate must be a string");
  }
  if (request.candidate.length > 200_000) {
    return fail(requestId, "INPUT_TOO_LARGE", "Candidate exceeds 200000 characters");
  }
  if (request.mode && request.mode !== "strict") {
    return fail(requestId, "BAD_REQUEST", "Only strict mode is accepted for GRPO scoring");
  }
  const sleepMs = Number(process.env.NELA_TEST_SLEEP_MS ?? 0);
  if (sleepMs > 0 && request.candidate === "__SLEEP__") {
    const until = Date.now() + sleepMs;
    while (Date.now() < until) {
      /* synchronous sleep so the caller can observe a timeout */
    }
  }
  try {
    const scored = scoreCandidate(toScoreRequest(request));
    return { request_id: requestId, ok: true, infrastructure_error: null, valid: scored.renderer_compatible, ...scored };
  } catch (error) {
    return fail(requestId, "VALIDATOR_CRASH", error instanceof Error ? error.message : "Validator crashed");
  }
}

function toScoreRequest(request: Record<string, unknown>): ScoreRequest {
  return {
    candidate: String(request.candidate),
    kind: request.kind === "slide" || request.kind === "deck" ? request.kind : "auto",
    expectedSlideCount: numberOrUndefined(request.expected_slide_count),
    expectedSchemaVersion: typeof request.expected_schema_version === "string" ? request.expected_schema_version : undefined,
    requiredContentIds: stringList(request.required_content_ids),
    requiredNumbers: stringList(request.required_numbers),
    assetRoot: typeof request.asset_root === "string" ? request.asset_root : undefined,
  };
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;
}

function fail(requestId: string | null, code: string, message: string): Record<string, unknown> {
  return {
    request_id: requestId,
    ok: false,
    infrastructure_error: { code, message },
    valid: false,
    json_parse_valid: false,
    schema_valid: false,
    semantic_valid: false,
    complete: false,
    renderer_compatible: false,
    errors: [],
    warnings: [],
  };
}
