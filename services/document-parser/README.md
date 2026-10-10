# NELA document parser

Stateless byte-based Rust parsing for the NELA integration API. The reusable
`nela-document-parser` library has no Tauri, graph, embedding, inference, or
network dependency. It shares paragraph extraction with the desktop doc-graph
TXT/Markdown/JSON adapter and shares extracted DrawingML text-run grouping with
the desktop PPTX parser. DOCX uses the same UI-independent XML helper.
Existing desktop PDF fallback remains unchanged.

## Run and connect

From the NELA repository root:

```sh
cargo test --locked --workspace
cargo run --locked -p nela-parser-service
```

Set `NELA_PARSER_TOKEN` to a secret with at least 32 characters before starting.
The default listener is `127.0.0.1:8091`; override with `NELA_PARSER_BIND`.
`NELA_PARSER_OCR=1` enables OCR; it is disabled by default.
`NELA_PARSER_TIMEOUT_SECONDS` defaults to 30, bounded to 1–60 seconds.

Parent API configuration:

```text
NELA_PARSER_URL=http://127.0.0.1:8091
NELA_PARSER_TOKEN=<same secret as worker>
```

Append `/parse` to the base URL. Parent APIs should call `/health` for reachability
(`/health` reports formats, limits and whether OCR is enabled)
and then a small authenticated TXT parse for credential validation. Never expose
this internal token to a browser. Tenant authorization, job persistence, usage,
and policy checks belong to the parent API; this worker has no tenant storage.

## Contract

`POST /parse`, `Authorization: Bearer <NELA_PARSER_TOKEN>`, JSON:

```json
{"filename":"cv.txt","mimeType":"text/plain","data":"SGVsbG8=","ocr":false}
```

`data` is standard base64 of file bytes, never a path, URL, or data URI. Unknown
fields are rejected. Filename must be a basename and is metadata only. Supported
extensions: PDF, DOCX, TXT, MD/Markdown, PPTX, XLSX, CSV, HTML/HTM. MIME must match
the extension; `application/octet-stream` is allowed, as is `text/plain` for
Markdown/CSV. MIME parameters such as UTF-8 charset are accepted.

Successful transport response (including unreadable files) is HTTP 200:

```json
{
  "hash":"<SHA-256 of original bytes>",
  "parserVersion":"nela-document-parser/0.1.0",
  "status":"complete",
  "blocks":[{"id":"<stable SHA-256 block ID>","text":"Hello","location":{"start":0,"end":5}}],
  "warnings":[]
}
```

Statuses: `complete` means supported text extraction completed without warnings;
`partial` means readable text exists but coverage/quality warnings apply;
`unreadable` means no readable text was produced. This is text extraction, not
layout reconstruction or OCR accuracy certification. All warnings are strings
with machine-readable prefixes. Persist warnings alongside extracted content.

Locations are optional: PDF `page`, PPTX `slide`, XLSX `sheet`/`cellRange`,
CSV `section` (record number), DOCX/HTML `section` (Document), text/Markdown
`start`/`end` (exclusive **UTF-8 byte offsets**). Pages/slides/rows and Excel
coordinates are 1-based. DOCX pagination is unavailable and never invented.
IDs repeat for identical bytes and extraction output; do not use them across
parser versions as a replacement for document-version guards.

Errors use `{"error":"code"}`: 400 malformed request/base64, 401 invalid token,
413 input/body limit, 415 unsupported format/filename/MIME, 422 OCR disabled,
429 both worker slots busy, 503 worker/temporary storage unavailable. Axum's
body-limit rejection is plain text, not the JSON error envelope. Do not retry
invalid files. Retry busy/unavailable requests with bounded backoff. Each call
is stateless; parent APIs supply any idempotency and cancellation/job controls.

## Coverage and resource limits

- Maximum decoded input: **10 MiB**; JSON body: 14 MiB.
- First **100 PDF pages**, **100 slides**, or **100 sheets**; explicit warnings
  when more exist. DOCX has no dependable page boundaries.
- Maximum **120,000 Unicode scalar characters**, 2,048 blocks, 10,000 rows per
  CSV/sheet. Truncation is `partial`, not silently complete.
- Office archives: 2,048 entries, 40 MiB total expanded data, 16 MiB per entry,
  maximum 200:1 expansion ratio, actual decompressed-size/CRC verification.
  Unsafe paths/symlinks and XML doctypes are rejected; no archive entries are
  extracted to disk. Some valid unusually compressible files may be rejected.
- Two concurrent child workers; no unbounded queue. On Unix, fresh process group,
  768 MiB address-space, 35 CPU seconds, 64 MiB file size, 64 descriptors, no
  core dumps. Parent kills the worker **and its OCR descendants** on timeout or
  cancelled request. Worker failure/timeout returns unreadable with a warning;
  incomplete in-memory results are not recoverable after a process kill.
- Plain text is UTF-8. Spreadsheet rows are readable delimited text with exact
  cell-range provenance; this version does not emit a separate structured-cell
  schema. DOCX main-body paragraphs/table-cell paragraphs are extracted; headers,
  footers and footnotes/endnotes trigger omission warnings. PPTX follows actual
  presentation relationship order; speaker notes trigger an omission warning.
  Embedded images/charts/attachments are not interpreted.

## OCR and deployment

OCR is CPU-only PDF fallback for pages without extracted text. Install
`poppler-utils`, `tesseract-ocr`, and English language data. Commands use fixed
arguments and filenames in a private request directory, no shell; eight seconds
per command, render longest edge capped at 2,000 pixels, OCR output capped at
1 MiB/page. Overall request deadline still applies. Mixed text/scanned PDFs retain
normal text and OCR only missing pages. `ocr_derived:<page>` warns that recognition
may be inaccurate; unresolved pages remain explicit. Empty/blank pages are
conservatively reported as requiring OCR. Missing tools return warnings.
No external model downloads or inference/provider calls happen at runtime.

```sh
docker compose -f services/document-parser/compose.yaml up --build
```

Compose supplies an unprivileged user, read-only filesystem, bounded tmpfs,
container CPU/memory/PID limits, dropped capabilities and an internal network
without outbound connectivity. Use this isolation for untrusted uploads; Unix
process limits alone are **not** a filesystem/syscall/network security sandbox.
For a containerized parent API, attach it to the internal network and use
`http://parser:8091`. Do not mount source trees, credentials, or user documents
into the container. Put TLS at the internal proxy if crossing hosts.
Temporary bytes are deleted with the request directory; tmpfs avoids durable
storage. No document contents or tokens are logged. Build downloads only Rust
dependencies and distribution packages, including bundled OCR language data.

## Verification

The fixtures generate small Office archives and PDFs in memory; tests cover all
formats, stable IDs, Unicode caps, exact offsets/cell coordinates, slide ordering,
archive traversal/bombs, MIME/path rejection, authentication and real local HTTP
through an isolated worker. Tests do not call production or download models.
Run optional system-tool OCR tests when Poppler/Tesseract are installed.
`cargo test --locked --workspace -- --include-ignored` includes blank/scanned PDF
OCR and overall deadline/cleanup fixtures using the installed tools, without
any downloads.
The desktop adapter is deliberately small; a full desktop build is independent
and may require its existing system/inference dependencies.
