//! Localhost-only HTTP POST to Tally XML gateway.
//!
//! Wine TallyPrime's built-in HTTP XML server handles requests sequentially on
//! a single worker; concurrent heavy exports (e.g. live dashboard tabs firing
//! alongside `tally_export_excel`) can stall queued requests past short read
//! timeouts. All normal and heavy Export calls acquire [`TALLY_HTTP_SEMAPHORE`]
//! so requests execute single-flight while reusing pooled [`reqwest::Client`]s.

use std::sync::OnceLock;
use std::time::Duration;
use tokio::sync::Semaphore;

/// Soft cap for Tally XML responses. Seeded voucher collections (Sales alone)
/// routinely exceed 8 MiB; keep headroom so mid-XML truncation does not drop
/// later months before client-side date filtering.
pub const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;

/// Marker appended when the soft cap truncates the body mid-stream.
pub const TRUNCATION_MARKER: &str = "\n<!-- NELA: response truncated -->";

/// Process-wide single-flight gate for Tally XML Export requests.
static TALLY_HTTP_SEMAPHORE: Semaphore = Semaphore::const_new(1);

static STANDARD_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
static LONG_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
static PROBE_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
static COMPANY_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
static HEALTH_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

fn build_client(connect_timeout: Duration, timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(connect_timeout)
        .timeout(timeout)
        .pool_max_idle_per_host(2)
        .no_proxy()
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn standard_client() -> Result<&'static reqwest::Client, String> {
    STANDARD_CLIENT
        .get_or_init(|| build_client(Duration::from_secs(5), Duration::from_secs(45)))
        .as_ref()
        .map_err(Clone::clone)
}

fn long_client() -> Result<&'static reqwest::Client, String> {
    LONG_CLIENT
        .get_or_init(|| build_client(Duration::from_secs(10), Duration::from_secs(90)))
        .as_ref()
        .map_err(Clone::clone)
}

fn probe_client() -> Result<&'static reqwest::Client, String> {
    PROBE_CLIENT
        .get_or_init(|| build_client(Duration::from_millis(400), Duration::from_millis(900)))
        .as_ref()
        .map_err(Clone::clone)
}

/// Company check: fail fast when nothing is listening, but allow a real
/// ledger export to finish. Port scans stay on the short probe client.
fn company_client() -> Result<&'static reqwest::Client, String> {
    COMPANY_CLIENT
        .get_or_init(|| build_client(Duration::from_millis(800), Duration::from_secs(20)))
        .as_ref()
        .map_err(Clone::clone)
}

/// Health ping: fail within a couple of seconds so a closed Tally is obvious,
/// without sitting behind a long books export.
fn health_client() -> Result<&'static reqwest::Client, String> {
    HEALTH_CLIENT
        .get_or_init(|| build_client(Duration::from_millis(800), Duration::from_millis(2000)))
        .as_ref()
        .map_err(Clone::clone)
}

/// Result of one health probe. `Busy` means NELA is already talking to Tally.
pub enum TallyHealth {
    Up(String),
    Busy,
    Unreachable,
    TimedOut,
    Failed,
}

/// Only loopback hosts are allowed in v1.
pub fn ensure_localhost(host: &str) -> Result<(), String> {
    let h = host.trim().to_lowercase();
    if h == "127.0.0.1" || h == "localhost" || h == "::1" {
        return Ok(());
    }
    Err(
        "Tally connector only allows localhost (127.0.0.1 / localhost). Remote LAN hosts are not enabled yet."
            .into(),
    )
}

pub async fn tally_http_post(host: &str, port: u16, xml: &str) -> Result<String, String> {
    ensure_localhost(host)?;
    let _permit = TALLY_HTTP_SEMAPHORE
        .acquire()
        .await
        .map_err(|_| "Tally HTTP queue closed".to_string())?;
    let client = standard_client()?;
    send_tally_xml(client, host, port, xml).await
}

/// Longer timeout for voucher collections (multi-MB Day Book / Sales exports).
pub async fn tally_http_post_long(host: &str, port: u16, xml: &str) -> Result<String, String> {
    ensure_localhost(host)?;
    let _permit = TALLY_HTTP_SEMAPHORE
        .acquire()
        .await
        .map_err(|_| "Tally HTTP queue closed".to_string())?;
    let client = long_client()?;
    send_tally_xml(client, host, port, xml).await
}

/// Fast probe for port scanning (short connect + total timeout; unserialized so
/// candidate ports are probed in parallel).
pub async fn tally_http_probe(host: &str, port: u16, xml: &str) -> Result<String, String> {
    ensure_localhost(host)?;
    let client = probe_client()?;
    send_tally_xml(client, host, port, xml).await
}

pub async fn tally_http_company_check(host: &str, port: u16, xml: &str) -> Result<String, String> {
    ensure_localhost(host)?;
    let _permit = TALLY_HTTP_SEMAPHORE
        .acquire()
        .await
        .map_err(|_| "Tally HTTP queue closed".to_string())?;
    let client = company_client()?;
    send_tally_xml(client, host, port, xml).await
}

/// One-shot reachability check. Does not wait behind an in-flight export:
/// if that export holds the gate, Tally is up and this returns [`TallyHealth::Busy`].
pub async fn tally_http_health(host: &str, port: u16, xml: &str) -> Result<TallyHealth, String> {
    ensure_localhost(host)?;
    let Ok(_permit) = TALLY_HTTP_SEMAPHORE.try_acquire() else {
        return Ok(TallyHealth::Busy);
    };
    let client = health_client()?;
    match send_tally_xml_kind(client, host, port, xml).await {
        Ok(body) => Ok(TallyHealth::Up(body)),
        Err(XmlSendError::Unreachable(_)) => Ok(TallyHealth::Unreachable),
        Err(XmlSendError::TimedOut(_)) => Ok(TallyHealth::TimedOut),
        Err(XmlSendError::Other(_)) => Ok(TallyHealth::Failed),
    }
}

enum XmlSendError {
    Unreachable(String),
    TimedOut(String),
    Other(String),
}

impl XmlSendError {
    fn into_message(self) -> String {
        match self {
            XmlSendError::Unreachable(e) | XmlSendError::TimedOut(e) | XmlSendError::Other(e) => e,
        }
    }
}

async fn send_tally_xml(
    client: &reqwest::Client,
    host: &str,
    port: u16,
    xml: &str,
) -> Result<String, String> {
    send_tally_xml_kind(client, host, port, xml)
        .await
        .map_err(XmlSendError::into_message)
}

async fn send_tally_xml_kind(
    client: &reqwest::Client,
    host: &str,
    port: u16,
    xml: &str,
) -> Result<String, XmlSendError> {
    if !(1..=65535).contains(&port) {
        return Err(XmlSendError::Other("Invalid Tally port.".into()));
    }
    let url = format!("http://{}:{}/", host.trim(), port);

    let res = client
        .post(&url)
        .header("Content-Type", "text/xml; charset=utf-8")
        .header("Accept", "text/xml, application/xml, */*")
        .body(xml.to_string())
        .send()
        .await
        .map_err(|e| {
            let message = if e.is_connect() || e.is_timeout() {
                format!(
                    "Could not reach Tally at {url}. Is TallyPrime running with HTTP Server enabled on port {port}?"
                )
            } else {
                format!("Tally request failed: {e}")
            };
            if e.is_timeout() {
                XmlSendError::TimedOut(message)
            } else if e.is_connect() {
                XmlSendError::Unreachable(message)
            } else {
                XmlSendError::Other(message)
            }
        })?;

    if !res.status().is_success() {
        return Err(XmlSendError::Other(format!(
            "Tally HTTP error {} — check HTTP Server settings.",
            res.status()
        )));
    }

    let bytes = res.bytes().await.map_err(|e| {
        let message = format!("Failed reading Tally response: {e}");
        if e.is_timeout() {
            XmlSendError::TimedOut(message)
        } else {
            XmlSendError::Other(message)
        }
    })?;
    let truncated = bytes.len() > MAX_RESPONSE_BYTES;
    let slice = if truncated {
        &bytes[..MAX_RESPONSE_BYTES]
    } else {
        &bytes
    };
    let mut text = String::from_utf8_lossy(slice).into_owned();
    if truncated {
        text.push_str(TRUNCATION_MARKER);
    }
    Ok(text)
}

pub fn response_was_truncated(body: &str) -> bool {
    body.contains("NELA: response truncated")
}
