use axum::{
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use nela_document_parser::{ParseResult, MAX_BYTES};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, process::Stdio, sync::Arc, time::Duration};
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::Semaphore,
};

#[cfg(test)]
mod tests;

const MAX_BODY: usize = 14 * 1024 * 1024;
const MAX_OUTPUT: u64 = 2 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    filename: String,
    mime_type: String,
    data: String,
    #[serde(default)]
    ocr: bool,
}

#[derive(Clone)]
struct App {
    token_hash: [u8; 32],
    slots: Arc<Semaphore>,
    timeout: Duration,
    ocr: bool,
}

fn router(app: App) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/parse", post(parse_request))
        .layer(DefaultBodyLimit::max(MAX_BODY))
        .with_state(app)
}

async fn health(State(app): State<App>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "status": "ok", "parserVersion": nela_document_parser::PARSER_VERSION,
        "ocrEnabled": app.ocr, "formats": ["pdf", "docx", "txt", "md", "pptx", "xlsx", "csv", "html"],
        "limits": {"bytes": MAX_BYTES, "pages": nela_document_parser::MAX_UNITS,
            "characters": nela_document_parser::MAX_CHARS, "timeoutSeconds": app.timeout.as_secs()}
    }))
}

fn error(status: StatusCode, code: &str) -> (StatusCode, Json<serde_json::Value>) {
    (status, Json(serde_json::json!({"error":code})))
}

async fn parse_request(
    State(app): State<App>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<ParseResult>, (StatusCode, Json<serde_json::Value>)> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    let hash: [u8; 32] = Sha256::digest(token.as_bytes()).into();
    if !bool::from(hash.ct_eq(&app.token_hash)) {
        return Err(error(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    let _permit = app
        .slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| error(StatusCode::TOO_MANY_REQUESTS, "parser_busy"))?;
    let req: Request = serde_json::from_slice(&body)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_request"))?;
    nela_document_parser::format(&req.filename, &req.mime_type)
        .map_err(|e| error(StatusCode::UNSUPPORTED_MEDIA_TYPE, e))?;
    if req.data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "input_limit"));
    }
    let bytes = STANDARD
        .decode(&req.data)
        .map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_base64"))?;
    if bytes.len() > MAX_BYTES {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "input_limit"));
    }
    if req.ocr && !app.ocr {
        return Err(error(StatusCode::UNPROCESSABLE_ENTITY, "ocr_disabled"));
    }
    let dir = tempfile::tempdir().map_err(|_| {
        error(
            StatusCode::SERVICE_UNAVAILABLE,
            "temporary_storage_unavailable",
        )
    })?;
    let mut cmd = tokio::process::Command::new(
        std::env::current_exe()
            .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "worker_unavailable"))?,
    );
    cmd.arg("--worker")
        .current_dir(dir.path())
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("TMPDIR", dir.path())
        .env("OMP_THREAD_LIMIT", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    unsafe {
        cmd.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            for (resource, value) in [
                (libc::RLIMIT_AS, 768 * 1024 * 1024),
                (libc::RLIMIT_CPU, 35),
                (libc::RLIMIT_FSIZE, 64 * 1024 * 1024),
                (libc::RLIMIT_NOFILE, 64),
                (libc::RLIMIT_CORE, 0),
            ] {
                let limit = libc::rlimit {
                    rlim_cur: value,
                    rlim_max: value,
                };
                if libc::setrlimit(resource, &limit) != 0 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| error(StatusCode::SERVICE_UNAVAILABLE, "worker_unavailable"))?;
    let pid = child.id().unwrap();
    let _group = ProcessGroup(pid);
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let input = serde_json::to_vec(&req).unwrap();
    let work = async {
        stdin.write_all(&input).await?;
        stdin.shutdown().await?;
        drop(stdin);
        let mut output = Vec::new();
        stdout.take(MAX_OUTPUT + 1).read_to_end(&mut output).await?;
        if output.len() as u64 > MAX_OUTPUT {
            return Err(std::io::Error::other("output_limit"));
        }
        let status = child.wait().await?;
        if !status.success() {
            return Err(std::io::Error::other("worker_failed"));
        }
        serde_json::from_slice::<ParseResult>(&output).map_err(std::io::Error::other)
    };
    match tokio::time::timeout(app.timeout, work).await {
        Ok(Ok(result)) => Ok(Json(result)),
        Ok(Err(_)) => Ok(Json(ParseResult::unreadable(
            &bytes,
            "worker_failed: resource limit or parser failure",
        ))),
        Err(_) => {
            let _ = child.kill().await;
            Ok(Json(ParseResult::unreadable(
                &bytes,
                "parse_timeout: coverage unavailable",
            )))
        }
    }
}

struct ProcessGroup(u32);
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            libc::kill(-(self.0 as i32), libc::SIGKILL);
        }
    }
}

fn worker() -> Result<(), Box<dyn std::error::Error>> {
    let mut input = Vec::new();
    std::io::stdin()
        .take((MAX_BODY + 1) as u64)
        .read_to_end(&mut input)?;
    if input.len() > MAX_BODY {
        return Err("input_limit".into());
    }
    let req: Request = serde_json::from_slice(&input)?;
    let bytes = STANDARD.decode(req.data)?;
    let mut result = nela_document_parser::parse(&bytes, &req.filename, &req.mime_type);
    if req.ocr && req.filename.to_ascii_lowercase().ends_with(".pdf") {
        ocr(&bytes, &mut result);
    }
    serde_json::to_writer(std::io::stdout(), &result)?;
    Ok(())
}

fn run_command(cmd: &mut std::process::Command) -> bool {
    run_command_with_timeout(cmd, Duration::from_secs(8))
}

fn run_command_with_timeout(cmd: &mut std::process::Command, timeout: Duration) -> bool {
    let mut child = match cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
            _ if start.elapsed() >= timeout => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
            _ => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

fn ocr(bytes: &[u8], result: &mut ParseResult) {
    let pages: Vec<usize> = result
        .warnings
        .iter()
        .filter_map(|w| {
            w.strip_prefix("page_no_text:")?
                .split(':')
                .next()?
                .parse()
                .ok()
        })
        .collect();
    if pages.is_empty() {
        return;
    }
    if std::fs::write("input.pdf", bytes).is_err() {
        result.warn("ocr_temporary_storage_failed");
        return;
    }
    for page in pages {
        if result.full() {
            result.warn_remaining("OCR pages");
            break;
        }
        let rendered = run_command(std::process::Command::new("pdftoppm").args([
            "-f",
            &page.to_string(),
            "-l",
            &page.to_string(),
            "-singlefile",
            "-scale-to",
            "2000",
            "-gray",
            "-png",
            "input.pdf",
            "page",
        ]));
        if !rendered {
            result.warn(format!("ocr_render_failed:{page}"));
            continue;
        }
        let recognized = run_command(
            std::process::Command::new("tesseract")
                .args(["page.png", "ocr", "-l", "eng", "--psm", "3"]),
        );
        if !recognized {
            result.warn(format!("ocr_failed:{page}"));
            continue;
        }
        let text = std::fs::File::open("ocr.txt").and_then(|f| {
            let mut s = String::new();
            f.take(1024 * 1024 + 1).read_to_string(&mut s)?;
            Ok(s)
        });
        if let Ok(text) = text {
            if text.len() > 1024 * 1024 {
                result.warn("ocr_output_limit");
                continue;
            }
            if !text.trim().is_empty() {
                result.push(
                    text.trim(),
                    Some(nela_document_parser::Location {
                        page: Some(page),
                        ..Default::default()
                    }),
                );
                result
                    .warnings
                    .retain(|w| !w.starts_with(&format!("page_no_text:{page}:")));
                result.warn(format!("ocr_derived:{page}: recognition may be inaccurate"));
            }
        }
        let _ = std::fs::remove_file("page.png");
        let _ = std::fs::remove_file("ocr.txt");
    }
    result
        .blocks
        .sort_by_key(|b| b.location.as_ref().and_then(|l| l.page).unwrap_or(0));
    result.finish();
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().any(|a| a == "--worker") {
        return worker();
    }
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()?
        .block_on(serve())
}

async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let token = std::env::var("NELA_PARSER_TOKEN").map_err(|_| "NELA_PARSER_TOKEN is required")?;
    if token.len() < 32 {
        return Err("NELA_PARSER_TOKEN must contain at least 32 characters".into());
    }
    let seconds = std::env::var("NELA_PARSER_TIMEOUT_SECONDS")
        .unwrap_or_else(|_| "30".into())
        .parse::<u64>()?
        .clamp(1, 60);
    let app = App {
        token_hash: Sha256::digest(token.as_bytes()).into(),
        slots: Arc::new(Semaphore::new(2)),
        timeout: Duration::from_secs(seconds),
        ocr: std::env::var("NELA_PARSER_OCR").as_deref() == Ok("1"),
    };
    let addr = std::env::var("NELA_PARSER_BIND").unwrap_or_else(|_| "127.0.0.1:8091".into());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, router(app)).await?;
    Ok(())
}
