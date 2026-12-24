//! Read-only TallyPrime XML-over-HTTP client (localhost only).
//!
//! Never sends Import / write requests. Host builds Export envelopes;
//! responses are parsed into compact JSON-friendly structs for LLM tools.

mod config;
mod http;
mod launch;
mod parse;
mod xml;

#[cfg(all(test, feature = "live-tally-e2e"))]
mod live_e2e;

pub use config::{
    disconnect, load_config, save_config, set_app_data_dir, TallyConfig, TallyStatus,
};
pub use launch::restart_session;
pub use http::{
    ensure_localhost, response_was_truncated, tally_http_post, tally_http_post_long,
    tally_http_probe, MAX_RESPONSE_BYTES,
};
pub use parse::{
    extract_lineerror, parse_active_company, parse_bills, parse_company_names, parse_daybook,
    parse_financial_statement, parse_groups, parse_ledgers, parse_outstanding_from_ledgers,
    parse_trial_balance, profit_and_loss_is_profitable, response_ok, resolve_company_name,
    summarize_balance_sheet, summarize_profit_and_loss, tally_export_error, BillRow, DaybookLine,
    GroupRow, LedgerEntryLeg, LedgerRow, OutstandingBucket, OutstandingSummary, StatementRow,
    StatementSummary,
};
pub use xml::{
    build_active_company_export, build_balance_sheet_export, build_bills_export,
    build_daybook_export, build_list_companies_export, build_list_groups_export,
    build_list_ledgers_export, build_ping_export, build_profit_and_loss_export,
    build_sales_export, build_trial_balance_export, escape_xml, normalize_tally_date,
    tally_display_date,
};

use std::sync::atomic::{AtomicU8, Ordering};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyScanResult {
    pub ok: bool,
    pub host: String,
    /// Ports that responded like Tally XML HTTP (first is preferred).
    pub ports: Vec<u16>,
    pub scanned: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Common Tally HTTP ports + a small band around the default.
fn candidate_ports() -> Vec<u16> {
    let mut ports: Vec<u16> = vec![
        9000, 9001, 9002, 9003, 9004, 9005, 9006, 9007, 9008, 9009, 9010, 9011,
        9999, 9998, 8000, 8080, 8888, 9090, 9400, 9401,
    ];
    ports.sort_unstable();
    ports.dedup();
    ports
}

fn looks_like_tally_response(body: &str) -> bool {
    let upper = body.to_uppercase();
    upper.contains("<ENVELOPE")
        || upper.contains("<RESPONSE")
        || upper.contains("TALLY")
        || upper.contains("<STATUS>")
}

/// Probe localhost candidate ports for a live Tally HTTP server.
pub async fn scan_ports(host: Option<String>) -> Result<TallyScanResult, String> {
    let host = host
        .unwrap_or_else(|| "127.0.0.1".into())
        .trim()
        .to_string();
    ensure_localhost(&host)?;
    let ports = candidate_ports();
    let scanned = ports.len();
    let xml = build_ping_export(None);

    let mut handles = Vec::with_capacity(ports.len());
    for port in ports {
        let host_c = host.clone();
        let xml_c = xml.clone();
        handles.push(tokio::spawn(async move {
            match tally_http_probe(&host_c, port, &xml_c).await {
                Ok(body) if looks_like_tally_response(&body) => Some(port),
                _ => None,
            }
        }));
    }

    let mut found: Vec<u16> = Vec::new();
    for h in handles {
        if let Ok(Some(port)) = h.await {
            found.push(port);
        }
    }
    found.sort_unstable();
    // Prefer 9000 when present, else lowest port.
    if let Some(i) = found.iter().position(|p| *p == 9000) {
        let p = found.remove(i);
        found.insert(0, p);
    }

    Ok(TallyScanResult {
        ok: !found.is_empty(),
        host,
        ports: found,
        scanned,
        error: None,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyLedgersResult {
    pub ok: bool,
    pub company: Option<String>,
    pub ledgers: Vec<LedgerRow>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyTrialBalanceResult {
    pub ok: bool,
    pub company: Option<String>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub rows: Vec<LedgerRow>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyStatementResult {
    pub ok: bool,
    pub company: Option<String>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub report: String,
    pub rows: Vec<StatementRow>,
    pub summary: StatementSummary,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyDaybookResult {
    pub ok: bool,
    pub company: Option<String>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub lines: Vec<DaybookLine>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyGroupsResult {
    pub ok: bool,
    pub company: Option<String>,
    pub groups: Vec<GroupRow>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyBillsResult {
    pub ok: bool,
    pub company: Option<String>,
    pub report: String,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub bills: Vec<BillRow>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyOutstandingResult {
    pub ok: bool,
    pub company: Option<String>,
    pub receivables: OutstandingBucket,
    pub payables: OutstandingBucket,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn cfg_or_err() -> Result<TallyConfig, String> {
    let cfg = load_config()?;
    if !cfg.connected {
        return Err(
            "Tally is not connected. Open Settings → Connections and connect Tally (HTTP Server on localhost)."
                .into(),
        );
    }
    Ok(cfg)
}

/// Follow the company open in Tally, then return the saved connection.
async fn cfg_for_request() -> Result<TallyConfig, String> {
    let mut cfg = cfg_or_err()?;
    match read_active_company(&cfg.host, cfg.port).await {
        Ok(Some(name)) if cfg.company.as_deref() != Some(name.as_str()) => {
            cfg.company = Some(name);
            save_config(&cfg)?;
        }
        _ => {}
    }
    Ok(cfg)
}

/// Consecutive timeouts before a slow Tally is treated as down.
/// A closed port (connection refused) drops the connection on the first miss.
const HEALTH_TIMEOUTS_BEFORE_DOWN: u8 = 2;
static HEALTH_TIMEOUTS: AtomicU8 = AtomicU8::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HealthSignal {
    Up,
    Busy,
    Unreachable,
    TimedOut,
    Failed,
}

/// Returns `(next_timeout_streak, mark_disconnected)`.
fn health_decision(streak: u8, signal: HealthSignal) -> (u8, bool) {
    match signal {
        HealthSignal::Up | HealthSignal::Busy | HealthSignal::Failed => (0, false),
        HealthSignal::Unreachable => (0, true),
        HealthSignal::TimedOut => {
            let next = streak.saturating_add(1);
            if next >= HEALTH_TIMEOUTS_BEFORE_DOWN {
                (0, true)
            } else {
                (next, false)
            }
        }
    }
}

fn down_message(host: &str, port: u16) -> String {
    format!("Tally is closed or not responding at {host}:{port}.")
}

async fn read_active_company(host: &str, port: u16) -> Result<Option<String>, String> {
    let body = http::tally_http_company_check(host, port, &build_active_company_export()).await?;
    Ok(parse_company_names(&body).into_iter().next())
}

fn remember_health(signal: HealthSignal) -> bool {
    let streak = HEALTH_TIMEOUTS.load(Ordering::Relaxed);
    let (next, down) = health_decision(streak, signal);
    HEALTH_TIMEOUTS.store(next, Ordering::Relaxed);
    down
}

fn status_kept(cfg: &TallyConfig, last_error: Option<String>) -> TallyStatus {
    TallyStatus {
        connected: cfg.connected,
        host: Some(cfg.host.clone()),
        port: Some(cfg.port),
        company: cfg.company.clone(),
        last_error,
        needs_restart: false,
    }
}

/// Probe Tally HTTP and optionally persist connection.
pub async fn connect(host: String, port: u16, company: Option<String>) -> Result<TallyStatus, String> {
    ensure_localhost(&host)?;
    if let launch::SessionPrep::NeedsRestart(message) =
        launch::prepare_session(&host, port).await?
    {
        return Ok(TallyStatus {
            connected: false,
            host: Some(host),
            port: Some(port),
            company,
            last_error: Some(message),
            needs_restart: true,
        });
    }
    let requested = company
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    // Resolve short names like "Quadragen" → exact Tally company name.
    // Wrong SVCURRENTCOMPANY returns STATUS=1 with zero ledgers (looks "empty").
    let companies_xml = tally_http_post(&host, port, &build_list_companies_export()).await?;
    let available = parse_company_names(&companies_xml);
    let active = read_active_company(&host, port).await.ok().flatten();
    let resolved = if let Some(req) = requested.as_deref() {
        Some(resolve_company_name(req, &available)?)
    } else {
        active
            .clone()
            .or_else(|| parse_active_company(&companies_xml))
            .or_else(|| available.first().cloned())
    };

    let xml = build_ping_export(resolved.as_deref());
    let body = tally_http_post(&host, port, &xml).await?;
    if !parse::response_ok(&body) && !body.to_uppercase().contains("ENVELOPE") {
        return Err(
            "Tally responded but the XML did not look like a successful export. Is a company loaded?"
                .into(),
        );
    }
    let (ledgers, _) = parse_ledgers(&body, 5);
    if ledgers.is_empty() {
        let hint = if available.is_empty() {
            "Load a company in Tally (Company → Select), then reconnect. Leave Company blank in NELA."
                .to_string()
        } else {
            format!(
                "Tally answered but returned no ledgers for “{}”. Load the right company in Tally, or reconnect with exact name like: {}",
                resolved.as_deref().unwrap_or("(loaded)"),
                available.iter().take(3).cloned().collect::<Vec<_>>().join(" · ")
            )
        };
        return Err(hint);
    }

    let company_final = resolved
        .or_else(|| parse_active_company(&body))
        .or(available.first().cloned());

    let cfg = TallyConfig {
        host: host.trim().to_string(),
        port,
        company: company_final,
        connected: true,
    };
    save_config(&cfg)?;
    HEALTH_TIMEOUTS.store(0, Ordering::Relaxed);
    Ok(status_from_config(cfg, None))
}

pub fn status() -> Result<TallyStatus, String> {
    match load_config() {
        Ok(cfg) if cfg.connected => Ok(status_from_config(cfg, None)),
        Ok(_) => Ok(TallyStatus {
            connected: false,
            host: None,
            port: None,
            company: None,
            last_error: None,
            needs_restart: false,
        }),
        Err(e) => Ok(TallyStatus {
            connected: false,
            host: None,
            port: None,
            company: None,
            last_error: Some(e),
            needs_restart: false,
        }),
    }
}

pub async fn ping() -> Result<TallyStatus, String> {
    let mut cfg = match load_config() {
        Ok(c) if !c.host.trim().is_empty() && c.port > 0 => c,
        _ => {
            return Ok(TallyStatus {
                connected: false,
                host: None,
                port: None,
                company: None,
                last_error: Some("Not connected".into()),
                needs_restart: false,
            });
        }
    };
    let was_connected = cfg.connected;
    let signal = match http::tally_http_health(&cfg.host, cfg.port, &build_active_company_export()).await
    {
        Ok(http::TallyHealth::Up(body)) => {
            if was_connected {
                if let Ok(fresh) = load_config() {
                    if !fresh.connected {
                        return Ok(status_kept(&fresh, None));
                    }
                }
            }
            let mut changed = false;
            if let Some(name) = parse_company_names(&body).into_iter().next() {
                if cfg.company.as_deref() != Some(name.as_str()) {
                    cfg.company = Some(name);
                    changed = true;
                }
            }
            if !cfg.connected {
                cfg.connected = true;
                changed = true;
            }
            if changed {
                save_config(&cfg)?;
            }
            HealthSignal::Up
        }
        Ok(http::TallyHealth::Busy) => HealthSignal::Busy,
        Ok(http::TallyHealth::Unreachable) => HealthSignal::Unreachable,
        Ok(http::TallyHealth::TimedOut) => HealthSignal::TimedOut,
        Ok(http::TallyHealth::Failed) => HealthSignal::Failed,
        Err(e) => return Ok(status_kept(&cfg, Some(e))),
    };
    if remember_health(signal) {
        cfg.connected = false;
        save_config(&cfg)?;
        return Ok(TallyStatus {
            connected: false,
            host: Some(cfg.host.clone()),
            port: Some(cfg.port),
            company: cfg.company.clone(),
            last_error: Some(down_message(&cfg.host, cfg.port)),
            needs_restart: false,
        });
    }
    Ok(status_kept(&cfg, None))
}

fn status_from_config(cfg: TallyConfig, last_error: Option<String>) -> TallyStatus {
    TallyStatus {
        connected: cfg.connected && last_error.is_none(),
        host: Some(cfg.host),
        port: Some(cfg.port),
        company: cfg.company,
        last_error,
        needs_restart: false,
    }
}

pub async fn list_ledgers(
    group: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyLedgersResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(200).clamp(1, 5000);
    let group = group
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let xml = build_list_ledgers_export(cfg.company.as_deref(), group.as_deref());
    match tally_http_post(&cfg.host, cfg.port, &xml).await {
        Ok(body) => {
            if let Some(err) = tally_export_error(&body) {
                return Ok(TallyLedgersResult {
                    ok: false,
                    company: cfg.company,
                    ledgers: vec![],
                    truncated: response_was_truncated(&body),
                    error: Some(err),
                });
            }
            let (ledgers, truncated) = parse_ledgers(&body, cap);
            Ok(TallyLedgersResult {
                ok: true,
                company: cfg.company,
                ledgers,
                truncated: truncated || response_was_truncated(&body),
                error: None,
            })
        }
        Err(e) => Ok(TallyLedgersResult {
            ok: false,
            company: cfg.company,
            ledgers: vec![],
            truncated: false,
            error: Some(e),
        }),
    }
}

pub async fn list_groups(max_rows: Option<usize>) -> Result<TallyGroupsResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(500).clamp(1, 5000);
    let xml = build_list_groups_export(cfg.company.as_deref());
    match tally_http_post(&cfg.host, cfg.port, &xml).await {
        Ok(body) => {
            if let Some(err) = tally_export_error(&body) {
                return Ok(TallyGroupsResult {
                    ok: false,
                    company: cfg.company,
                    groups: vec![],
                    truncated: response_was_truncated(&body),
                    error: Some(err),
                });
            }
            let (groups, truncated) = parse_groups(&body, cap);
            Ok(TallyGroupsResult {
                ok: true,
                company: cfg.company,
                groups,
                truncated: truncated || response_was_truncated(&body),
                error: None,
            })
        }
        Err(e) => Ok(TallyGroupsResult {
            ok: false,
            company: cfg.company,
            groups: vec![],
            truncated: false,
            error: Some(e),
        }),
    }
}

/// Bill-wise outstanding (`Bills Receivable` or `Bills Payable`). Feature-flagged for bill-wise companies.
pub async fn bills(
    report: &str,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyBillsResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(200).clamp(1, 5000);
    let report = match report.trim().to_ascii_lowercase().as_str() {
        "payable" | "payables" | "bills payable" => "Bills Payable",
        _ => "Bills Receivable",
    };
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());
    let xml = build_bills_export(report, cfg.company.as_deref(), from.as_deref(), to.as_deref());
    match tally_http_post(&cfg.host, cfg.port, &xml).await {
        Ok(body) => {
            if let Some(err) = tally_export_error(&body) {
                return Ok(TallyBillsResult {
                    ok: false,
                    company: cfg.company,
                    report: report.into(),
                    from_date: from,
                    to_date: to,
                    bills: vec![],
                    truncated: response_was_truncated(&body),
                    error: Some(err),
                });
            }
            let (bills, truncated) = parse_bills(&body, cap);
            Ok(TallyBillsResult {
                ok: true,
                company: cfg.company,
                report: report.into(),
                from_date: from,
                to_date: to,
                bills,
                truncated: truncated || response_was_truncated(&body),
                error: None,
            })
        }
        Err(e) => Ok(TallyBillsResult {
            ok: false,
            company: cfg.company,
            report: report.into(),
            from_date: from,
            to_date: to,
            bills: vec![],
            truncated: false,
            error: Some(e),
        }),
    }
}

pub async fn trial_balance(
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyTrialBalanceResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(200).clamp(1, 5000);
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());
    let xml = build_trial_balance_export(cfg.company.as_deref(), from.as_deref(), to.as_deref());
    match tally_http_post(&cfg.host, cfg.port, &xml).await {
        Ok(body) => {
            if let Some(err) = tally_export_error(&body) {
                return Ok(TallyTrialBalanceResult {
                    ok: false,
                    company: cfg.company,
                    from_date: from,
                    to_date: to,
                    rows: vec![],
                    truncated: response_was_truncated(&body),
                    error: Some(err),
                });
            }
            let (rows, truncated) = parse_trial_balance(&body, cap);
            let empty = rows.is_empty();
            Ok(TallyTrialBalanceResult {
                ok: true,
                company: cfg.company,
                from_date: from,
                to_date: to,
                rows,
                truncated: truncated || response_was_truncated(&body),
                error: if empty {
                    Some(
                        "Trial Balance returned no group rows. Try another date range (e.g. an older FY) or confirm books are open in Tally."
                            .into(),
                    )
                } else {
                    None
                },
            })
        }
        Err(e) => Ok(TallyTrialBalanceResult {
            ok: false,
            company: cfg.company,
            from_date: from,
            to_date: to,
            rows: vec![],
            truncated: false,
            error: Some(e),
        }),
    }
}

async fn financial_statement(
    report: &str,
    xml: String,
    from: Option<String>,
    to: Option<String>,
    company: Option<String>,
    host: &str,
    port: u16,
    cap: usize,
    empty_hint: &str,
) -> TallyStatementResult {
    match tally_http_post(host, port, &xml).await {
        Ok(body) => {
            if let Some(err) = tally_export_error(&body) {
                return TallyStatementResult {
                    ok: false,
                    company,
                    from_date: from,
                    to_date: to,
                    report: report.into(),
                    rows: vec![],
                    summary: StatementSummary::default(),
                    truncated: response_was_truncated(&body),
                    error: Some(err),
                };
            }
            let (rows, truncated) = parse_financial_statement(&body, cap);
            let summary = if report == "Profit and Loss" {
                summarize_profit_and_loss(&rows)
            } else {
                summarize_balance_sheet(&rows)
            };
            let empty = rows.is_empty();
            TallyStatementResult {
                ok: true,
                company,
                from_date: from,
                to_date: to,
                report: report.into(),
                rows,
                summary,
                truncated: truncated || response_was_truncated(&body),
                error: if empty {
                    Some(empty_hint.into())
                } else {
                    None
                },
            }
        }
        Err(e) => TallyStatementResult {
            ok: false,
            company,
            from_date: from,
            to_date: to,
            report: report.into(),
            rows: vec![],
            summary: StatementSummary::default(),
            truncated: false,
            error: Some(e),
        },
    }
}

pub async fn balance_sheet(
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyStatementResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(200).clamp(1, 5000);
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());
    let xml = build_balance_sheet_export(cfg.company.as_deref(), from.as_deref(), to.as_deref());
    Ok(financial_statement(
        "Balance Sheet",
        xml,
        from,
        to,
        cfg.company,
        &cfg.host,
        cfg.port,
        cap,
        "Balance Sheet returned no lines. Try another date range or confirm books are open in Tally.",
    )
    .await)
}

pub async fn profit_and_loss(
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyStatementResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(200).clamp(1, 5000);
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());
    let xml = build_profit_and_loss_export(cfg.company.as_deref(), from.as_deref(), to.as_deref());
    Ok(financial_statement(
        "Profit and Loss",
        xml,
        from,
        to,
        cfg.company,
        &cfg.host,
        cfg.port,
        cap,
        "Profit and Loss returned no lines. Try another date range or confirm books are open in Tally.",
    )
    .await)
}

pub async fn daybook(
    from_date: Option<String>,
    to_date: Option<String>,
    voucher_type: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyDaybookResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(100).clamp(1, 5000);
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());
    let vtype = voucher_type
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    // Untyped dumps are huge; fan out by common voucher types when no type given.
    let types: Vec<Option<&str>> = match vtype.as_deref() {
        Some(t) => vec![Some(t)],
        None => [
            "Sales",
            "Purchase",
            "Payment",
            "Receipt",
            "Contra",
            "Journal",
            "Credit Note",
            "Debit Note",
        ]
        .into_iter()
        .map(Some)
        .collect(),
    };

    let mut raw_lines = Vec::new();
    let mut truncated = false;
    let mut last_err: Option<String> = None;
    for vt in types {
        let xml = build_daybook_export(
            cfg.company.as_deref(),
            from.as_deref(),
            to.as_deref(),
            vt,
        );
        match tally_http_post_long(&cfg.host, cfg.port, &xml).await {
            Ok(body) => {
                if let Some(err) = tally_export_error(&body) {
                    last_err = Some(err);
                    continue;
                }
                let (lines, parse_trunc) = parse_daybook(&body, 5000);
                truncated |= parse_trunc || response_was_truncated(&body);
                raw_lines.extend(lines);
            }
            Err(e) => {
                last_err = Some(e);
            }
        }
    }

    if raw_lines.is_empty() {
        return Ok(TallyDaybookResult {
            ok: false,
            company: cfg.company,
            from_date: from,
            to_date: to,
            lines: vec![],
            truncated: false,
            error: last_err.or_else(|| Some("No vouchers returned from Tally.".into())),
        });
    }

    let mut lines = filter_daybook_lines(
        raw_lines,
        from.as_deref(),
        to.as_deref(),
        vtype.as_deref(),
    );
    truncated |= lines.len() > cap;
    lines.truncate(cap);
    Ok(TallyDaybookResult {
        ok: true,
        company: cfg.company,
        from_date: from,
        to_date: to,
        lines,
        truncated,
        error: None,
    })
}

pub async fn outstanding(max_rows: Option<usize>) -> Result<TallyOutstandingResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(50).clamp(1, 5000);
    // Fetch ledgers under Sundry Debtors / Creditors via two collection exports.
    let debtors_xml =
        build_list_ledgers_export(cfg.company.as_deref(), Some("Sundry Debtors"));
    let creditors_xml =
        build_list_ledgers_export(cfg.company.as_deref(), Some("Sundry Creditors"));

    let debtors_body = tally_http_post(&cfg.host, cfg.port, &debtors_xml).await;
    let creditors_body = tally_http_post(&cfg.host, cfg.port, &creditors_xml).await;

    match (debtors_body, creditors_body) {
        (Ok(d), Ok(c)) => {
            let (recv, _) = parse_ledgers(&d, cap);
            let (pay, _) = parse_ledgers(&c, cap);
            let summary = parse_outstanding_from_ledgers(recv, pay);
            Ok(TallyOutstandingResult {
                ok: true,
                company: cfg.company,
                receivables: summary.receivables,
                payables: summary.payables,
                error: None,
            })
        }
        (Err(e), _) | (_, Err(e)) => Ok(TallyOutstandingResult {
            ok: false,
            company: cfg.company,
            receivables: OutstandingBucket::default(),
            payables: OutstandingBucket::default(),
            error: Some(e),
        }),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedAmount {
    pub name: String,
    pub amount: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallySalesSummary {
    pub total: f64,
    pub voucher_count: usize,
    pub party_count: usize,
    pub by_day: Vec<NamedAmount>,
    pub by_party: Vec<NamedAmount>,
    pub export_total: f64,
    pub domestic_total: f64,
    pub export_voucher_count: usize,
    pub domestic_voucher_count: usize,
    pub by_day_export: Vec<NamedAmount>,
    pub by_day_domestic: Vec<NamedAmount>,
    pub by_month: Vec<NamedAmount>,
    pub by_month_export: Vec<NamedAmount>,
    pub by_month_domestic: Vec<NamedAmount>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallySalesResult {
    pub ok: bool,
    pub company: Option<String>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub lines: Vec<DaybookLine>,
    pub summary: TallySalesSummary,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyCashBankBucket {
    pub group: String,
    pub total: f64,
    pub ledgers: Vec<LedgerRow>,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TallyCashBankResult {
    pub ok: bool,
    pub company: Option<String>,
    pub from_date: Option<String>,
    pub to_date: Option<String>,
    pub cash: TallyCashBankBucket,
    pub bank: TallyCashBankBucket,
    /// Payment / Receipt / Contra vouchers in the date window (for movement charts).
    pub movement: Vec<DaybookLine>,
    pub movement_by_day: Vec<NamedAmount>,
    pub truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn parse_amount_f64(raw: Option<&str>) -> f64 {
    let Some(s) = raw.map(str::trim).filter(|t| !t.is_empty()) else {
        return 0.0;
    };
    let cleaned: String = s.chars().filter(|c| *c != ',').collect();
    if let Ok(n) = cleaned.parse::<f64>() {
        return n;
    }
    // Multi-currency Tally text: "... = -₹ 2404333.80" (₹ may show as ?)
    let focus = cleaned
        .rsplit_once('=')
        .map(|(_, r)| r.trim())
        .unwrap_or(cleaned.as_str());
    let mut num = String::new();
    let mut started = false;
    let mut seen_sign = false;
    for ch in focus.chars() {
        if !started {
            if ch == '-' || ch == '+' {
                if seen_sign {
                    continue;
                }
                num.push(ch);
                seen_sign = true;
                continue;
            }
            if ch.is_ascii_digit() {
                num.push(ch);
                started = true;
            }
            continue;
        }
        if ch.is_ascii_digit() || ch == '.' {
            num.push(ch);
        } else {
            break;
        }
    }
    num.parse::<f64>().unwrap_or(0.0)
}

fn normalize_day_key(raw: Option<&str>) -> String {
    let Some(s) = raw.map(str::trim).filter(|t| !t.is_empty()) else {
        return "unknown".into();
    };
    let digits: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.len() >= 8 {
        let d = &digits[..8];
        return format!("{}-{}-{}", &d[0..4], &d[4..6], &d[6..8]);
    }
    if s.len() >= 10 && s.as_bytes().get(4) == Some(&b'-') {
        return s[..10].to_string();
    }
    s.to_string()
}

/// Compact `YYYYMMDD` for range compares. Accepts Tally `20260401`, `1-Apr-2026`, etc.
fn date_yyyymmdd(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    normalize_tally_date(s).and_then(|n| {
        if n.len() == 8 && n.chars().all(|c| c.is_ascii_digit()) {
            Some(n)
        } else {
            let digits: String = n.chars().filter(|c| c.is_ascii_digit()).collect();
            (digits.len() >= 8).then(|| digits[..8].to_string())
        }
    })
}

fn voucher_type_matches(line_type: Option<&str>, wanted: &str) -> bool {
    let Some(got) = line_type.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    got.eq_ignore_ascii_case(wanted.trim())
}

/// Apply period + optional voucher-type filters after export.
/// TallyPrime often ignores SVFROMDATE on Day Book; `$Date` TDL filters are unreliable.
fn filter_daybook_lines(
    lines: Vec<DaybookLine>,
    from: Option<&str>,
    to: Option<&str>,
    voucher_type: Option<&str>,
) -> Vec<DaybookLine> {
    let from_key = from.and_then(|s| date_yyyymmdd(Some(s)));
    let to_key = to.and_then(|s| date_yyyymmdd(Some(s)));
    let vtype = voucher_type
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    lines
        .into_iter()
        .filter(|line| {
            if let Some(ref want) = vtype {
                if !voucher_type_matches(line.voucher_type.as_deref(), want) {
                    return false;
                }
            }
            if from_key.is_none() && to_key.is_none() {
                return true;
            }
            let Some(d) = date_yyyymmdd(line.date.as_deref()) else {
                return false;
            };
            if let Some(ref f) = from_key {
                if d.as_str() < f.as_str() {
                    return false;
                }
            }
            if let Some(ref t) = to_key {
                if d.as_str() > t.as_str() {
                    return false;
                }
            }
            true
        })
        .collect()
}

fn aggregate_named(map: &std::collections::BTreeMap<String, f64>, limit: usize) -> Vec<NamedAmount> {
    let mut items: Vec<NamedAmount> = map
        .iter()
        .map(|(name, amount)| NamedAmount {
            name: name.clone(),
            amount: *amount,
        })
        .collect();
    items.sort_by(|a, b| {
        b.amount
            .partial_cmp(&a.amount)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    items.truncate(limit);
    items
}

fn named_amounts(map: std::collections::BTreeMap<String, f64>) -> Vec<NamedAmount> {
    map.into_iter()
        .map(|(name, amount)| NamedAmount { name, amount })
        .collect()
}

fn month_key_from_day(day: &str) -> String {
    if day.len() >= 7 && day.as_bytes().get(4) == Some(&b'-') {
        day[..7].to_string()
    } else {
        day.to_string()
    }
}

fn rollup_months(by_day: &std::collections::BTreeMap<String, f64>) -> std::collections::BTreeMap<String, f64> {
    let mut months = std::collections::BTreeMap::new();
    for (day, amount) in by_day {
        *months.entry(month_key_from_day(day)).or_insert(0.0) += *amount;
    }
    months
}

/// Export / international sales are posted to a Sales ledger whose name includes Export.
fn is_export_sales_ledger(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.starts_with("sales") && lower.contains("export")
}

fn sales_line_is_export(line: &DaybookLine) -> bool {
    line.ledger_entries
        .iter()
        .any(|leg| is_export_sales_ledger(&leg.ledger))
}

fn sales_line_is_domestic(line: &DaybookLine) -> bool {
    if sales_line_is_export(line) {
        return false;
    }
    line.ledger_entries.iter().any(|leg| {
        let lower = leg.ledger.trim().to_ascii_lowercase();
        lower == "sales" || (lower.starts_with("sales") && !lower.contains("export"))
    })
}

fn summarize_sales_lines(lines: &[DaybookLine]) -> TallySalesSummary {
    use std::collections::{BTreeMap, HashSet};
    let mut total = 0.0;
    let mut export_total = 0.0;
    let mut domestic_total = 0.0;
    let mut export_voucher_count = 0usize;
    let mut domestic_voucher_count = 0usize;
    let mut by_day: BTreeMap<String, f64> = BTreeMap::new();
    let mut by_day_export: BTreeMap<String, f64> = BTreeMap::new();
    let mut by_day_domestic: BTreeMap<String, f64> = BTreeMap::new();
    let mut by_party: BTreeMap<String, f64> = BTreeMap::new();
    let mut parties: HashSet<String> = HashSet::new();
    for line in lines {
        let amt = parse_amount_f64(line.amount.as_deref()).abs();
        total += amt;
        let day = normalize_day_key(line.date.as_deref());
        *by_day.entry(day.clone()).or_insert(0.0) += amt;
        if sales_line_is_export(line) {
            export_total += amt;
            export_voucher_count += 1;
            *by_day_export.entry(day).or_insert(0.0) += amt;
        } else if sales_line_is_domestic(line) {
            domestic_total += amt;
            domestic_voucher_count += 1;
            *by_day_domestic.entry(day).or_insert(0.0) += amt;
        }
        let party = line
            .party
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Unknown")
            .to_string();
        parties.insert(party.clone());
        *by_party.entry(party).or_insert(0.0) += amt;
    }
    let by_party_vec = aggregate_named(&by_party, by_party.len().max(1));
    let by_month = rollup_months(&by_day);
    let by_month_export = rollup_months(&by_day_export);
    let by_month_domestic = rollup_months(&by_day_domestic);
    TallySalesSummary {
        total,
        voucher_count: lines.len(),
        party_count: parties.len(),
        by_day: named_amounts(by_day),
        by_party: by_party_vec,
        export_total,
        domestic_total,
        export_voucher_count,
        domestic_voucher_count,
        by_day_export: named_amounts(by_day_export),
        by_day_domestic: named_amounts(by_day_domestic),
        by_month: named_amounts(by_month),
        by_month_export: named_amounts(by_month_export),
        by_month_domestic: named_amounts(by_month_domestic),
    }
}

/// Keep voucher rows capped for chat, but summarise every filtered sales line.
fn cap_sales_lines(
    mut lines: Vec<DaybookLine>,
    cap: usize,
) -> (Vec<DaybookLine>, TallySalesSummary, bool) {
    let summary = summarize_sales_lines(&lines);
    let truncated = lines.len() > cap;
    lines.truncate(cap);
    (lines, summary, truncated)
}

fn bucket_from_ledgers(group: &str, ledgers: Vec<LedgerRow>) -> TallyCashBankBucket {
    let total: f64 = ledgers
        .iter()
        .map(|l| parse_amount_f64(l.closing_balance.as_deref()).abs())
        .sum();
    let count = ledgers.len();
    TallyCashBankBucket {
        group: group.to_string(),
        total,
        ledgers,
        count,
    }
}

fn is_cash_movement_type(vtype: Option<&str>) -> bool {
    let Some(t) = vtype.map(|s| s.trim().to_ascii_lowercase()) else {
        return false;
    };
    t == "payment" || t == "receipt" || t == "contra"
}

/// Sales vouchers for a period with by-day / by-party summaries.
pub async fn sales(
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallySalesResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(200).clamp(1, 5000);
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());
    let xml = build_sales_export(cfg.company.as_deref(), from.as_deref(), to.as_deref());
    match tally_http_post_long(&cfg.host, cfg.port, &xml).await {
        Ok(body) => {
            // Parse the full collection first. Date filters run after export, so a
            // low parse cap would drop later months before the period is applied.
            let (raw_lines, parse_trunc) = parse_daybook(&body, 50_000);
            let lines = filter_daybook_lines(
                raw_lines,
                from.as_deref(),
                to.as_deref(),
                Some("Sales"),
            );
            let (lines, summary, cap_trunc) = cap_sales_lines(lines, cap);
            let truncated = parse_trunc || response_was_truncated(&body) || cap_trunc;
            Ok(TallySalesResult {
                ok: true,
                company: cfg.company,
                from_date: from,
                to_date: to,
                lines,
                summary,
                truncated,
                error: None,
            })
        }
        Err(e) => Ok(TallySalesResult {
            ok: false,
            company: cfg.company,
            from_date: from,
            to_date: to,
            lines: vec![],
            summary: TallySalesSummary {
                total: 0.0,
                voucher_count: 0,
                party_count: 0,
                by_day: vec![],
                by_party: vec![],
                export_total: 0.0,
                domestic_total: 0.0,
                export_voucher_count: 0,
                domestic_voucher_count: 0,
                by_day_export: vec![],
                by_day_domestic: vec![],
                by_month: vec![],
                by_month_export: vec![],
                by_month_domestic: vec![],
            },
            truncated: false,
            error: Some(e),
        }),
    }
}

/// Cash-in-Hand + Bank Accounts balances, plus Payment/Receipt/Contra movement.
pub async fn cash_bank(
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyCashBankResult, String> {
    let cfg = cfg_for_request().await?;
    let cap = max_rows.unwrap_or(100).clamp(1, 5000);
    let from = from_date.filter(|s| !s.trim().is_empty());
    let to = to_date.filter(|s| !s.trim().is_empty());

    let cash_xml = build_list_ledgers_export(cfg.company.as_deref(), Some("Cash-in-Hand"));
    let bank_xml = build_list_ledgers_export(cfg.company.as_deref(), Some("Bank Accounts"));
    // Typed collections: untyped voucher export is multi‑10MB and `$Date` TDL
    // filters do not work on this Tally build; `$VoucherTypeName` does.
    let pay_xml = build_daybook_export(
        cfg.company.as_deref(),
        from.as_deref(),
        to.as_deref(),
        Some("Payment"),
    );
    let rcpt_xml = build_daybook_export(
        cfg.company.as_deref(),
        from.as_deref(),
        to.as_deref(),
        Some("Receipt"),
    );
    let contra_xml = build_daybook_export(
        cfg.company.as_deref(),
        from.as_deref(),
        to.as_deref(),
        Some("Contra"),
    );

    let cash_body = tally_http_post(&cfg.host, cfg.port, &cash_xml).await;
    let bank_body = tally_http_post(&cfg.host, cfg.port, &bank_xml).await;
    let pay_body = tally_http_post_long(&cfg.host, cfg.port, &pay_xml).await;
    let rcpt_body = tally_http_post_long(&cfg.host, cfg.port, &rcpt_xml).await;
    let contra_body = tally_http_post_long(&cfg.host, cfg.port, &contra_xml).await;

    match (cash_body, bank_body, pay_body, rcpt_body, contra_body) {
        (Ok(c), Ok(b), Ok(p), Ok(r), Ok(co)) => {
            let (cash_ledgers, _) = parse_ledgers(&c, cap);
            let (bank_ledgers, _) = parse_ledgers(&b, cap);
            // Filter each type on its own before merging so a shared `.take(cap)`
            // cannot drop all Receipt/Contra rows when Payments alone fill the cap.
            let mut truncated = false;
            let mut movement = Vec::new();
            let per_type = (cap / 3).max(1);
            for body in [&p, &r, &co] {
                let (lines, t) = parse_daybook(body, 5000);
                truncated |= t || response_was_truncated(body);
                let mut filtered = filter_daybook_lines(
                    lines,
                    from.as_deref(),
                    to.as_deref(),
                    None,
                );
                filtered.retain(|l| is_cash_movement_type(l.voucher_type.as_deref()));
                if filtered.len() > per_type {
                    truncated = true;
                    filtered.truncate(per_type);
                }
                movement.extend(filtered);
            }
            movement.sort_by(|a, b| {
                date_yyyymmdd(a.date.as_deref())
                    .cmp(&date_yyyymmdd(b.date.as_deref()))
                    .then_with(|| {
                        a.voucher_number
                            .as_deref()
                            .unwrap_or("")
                            .cmp(b.voucher_number.as_deref().unwrap_or(""))
                    })
            });
            if movement.len() > cap {
                truncated = true;
                movement.truncate(cap);
            }
            let mut by_day: std::collections::BTreeMap<String, f64> =
                std::collections::BTreeMap::new();
            for line in &movement {
                let amt = parse_amount_f64(line.amount.as_deref()).abs();
                let day = normalize_day_key(line.date.as_deref());
                *by_day.entry(day).or_insert(0.0) += amt;
            }
            let movement_by_day: Vec<NamedAmount> = by_day
                .into_iter()
                .map(|(name, amount)| NamedAmount { name, amount })
                .collect();
            Ok(TallyCashBankResult {
                ok: true,
                company: cfg.company,
                from_date: from,
                to_date: to,
                cash: bucket_from_ledgers("Cash-in-Hand", cash_ledgers),
                bank: bucket_from_ledgers("Bank Accounts", bank_ledgers),
                movement,
                movement_by_day,
                truncated,
                error: None,
            })
        }
        (Err(e), _, _, _, _)
        | (_, Err(e), _, _, _)
        | (_, _, Err(e), _, _)
        | (_, _, _, Err(e), _)
        | (_, _, _, _, Err(e)) => Ok(TallyCashBankResult {
            ok: false,
            company: cfg.company,
            from_date: from,
            to_date: to,
            cash: TallyCashBankBucket {
                group: "Cash-in-Hand".into(),
                total: 0.0,
                ledgers: vec![],
                count: 0,
            },
            bank: TallyCashBankBucket {
                group: "Bank Accounts".into(),
                total: 0.0,
                ledgers: vec![],
                count: 0,
            },
            movement: vec![],
            movement_by_day: vec![],
            truncated: false,
            error: Some(e),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_localhost() {
        assert!(ensure_localhost("127.0.0.1").is_ok());
        assert!(ensure_localhost("localhost").is_ok());
        assert!(ensure_localhost("::1").is_ok());
        assert!(ensure_localhost("192.168.1.5").is_err());
        assert!(ensure_localhost("evil.example.com").is_err());
    }

    #[test]
    fn closed_tally_drops_immediately_and_one_timeout_does_not() {
        assert_eq!(
            health_decision(0, HealthSignal::Unreachable),
            (0, true)
        );
        assert_eq!(health_decision(0, HealthSignal::TimedOut), (1, false));
        assert_eq!(health_decision(1, HealthSignal::TimedOut), (0, true));
        assert_eq!(health_decision(1, HealthSignal::Busy), (0, false));
        assert_eq!(health_decision(1, HealthSignal::Up), (0, false));
    }

    #[test]
    fn active_company_export_does_not_pin_a_saved_name() {
        let xml = build_active_company_export();
        assert!(xml.contains("ID>NELA Active Company<"));
        assert!(xml.contains("$$CurrentCompany"));
        assert!(!xml.contains("SVCURRENTCOMPANY"));
    }

    #[test]
    fn candidate_ports_include_common_alternates() {
        let ports = candidate_ports();
        assert!(ports.contains(&9000));
        assert!(ports.contains(&9999));
    }

    #[test]
    fn resolves_short_company_name() {
        let available = vec![
            "QUADRAGEN VETHEALTH PVT. LTD., - (10-13)".into(),
            "Other Co".into(),
        ];
        let got = resolve_company_name("Quadragen", &available).unwrap();
        assert!(got.to_uppercase().contains("QUADRAGEN"));
    }

    #[test]
    fn normalizes_human_dates() {
        assert_eq!(
            normalize_tally_date("1-Jun-2010").as_deref(),
            Some("20100601")
        );
        assert_eq!(
            normalize_tally_date("2010-07-31").as_deref(),
            Some("20100731")
        );
        assert_eq!(
            tally_display_date("20100601").as_deref(),
            Some("1-Jun-2010")
        );
    }

    #[test]
    fn parses_ledger_name_attribute() {
        let fixture = r#"
<ENVELOPE><BODY><DATA><COLLECTION>
 <LEDGER NAME="3 A PHARMA" RESERVEDNAME="">
  <LANGUAGENAME.LIST><NAME.LIST><NAME>3 A PHARMA</NAME></NAME.LIST></LANGUAGENAME.LIST>
 </LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>"#;
        let (rows, _) = parse_ledgers(fixture, 10);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "3 A PHARMA");
    }

    #[test]
    fn ledger_count_tag_does_not_hide_the_first_ledger() {
        let fixture = r#"
<ENVELOPE><BODY>
 <DESC><CMPINFO><LEDGER>0</LEDGER><COMPANY>0</COMPANY></CMPINFO></DESC>
 <DATA><COLLECTION>
  <LEDGER NAME="Acme Logistics 0002" RESERVEDNAME="">
   <LANGUAGENAME.LIST><NAME.LIST><NAME>Acme Logistics 0002</NAME></NAME.LIST></LANGUAGENAME.LIST>
  </LEDGER>
 </COLLECTION></DATA>
</BODY></ENVELOPE>"#;
        let (rows, truncated) = parse_ledgers(fixture, 1);
        assert!(!truncated);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].name, "Acme Logistics 0002");
    }

    #[test]
    fn daybook_xml_uses_voucher_collection() {
        let xml = build_daybook_export(None, Some("20100601"), Some("20100731"), None);
        assert!(xml.contains("NELA DayBook"));
        assert!(xml.contains("TYPE>Collection"));
        assert!(xml.contains("<TYPE>Voucher</TYPE>"));
        assert!(!xml.contains("ID>Day Book"));
    }

    #[test]
    fn daybook_xml_filters_voucher_type_server_side() {
        let xml = build_daybook_export(None, None, None, Some("Sales"));
        assert!(xml.contains(r#"$VoucherTypeName = "Sales""#));
        assert!(xml.contains("NELAVchTypeFilter"));
    }

    #[test]
    fn filters_daybook_lines_by_date_and_type() {
        let lines = vec![
            DaybookLine {
                date: Some("20260415".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: Some("1".into()),
                party: Some("Acme".into()),
                amount: Some("100".into()),
                narration: None,
                ledger_entries: vec![],
            },
            DaybookLine {
                date: Some("1-Dec-2026".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: Some("2".into()),
                party: Some("Probe".into()),
                amount: Some("1180".into()),
                narration: Some("date probe".into()),
                ledger_entries: vec![],
            },
            DaybookLine {
                date: Some("20260420".into()),
                voucher_type: Some("Payment".into()),
                voucher_number: Some("3".into()),
                party: Some("Vendor".into()),
                amount: Some("50".into()),
                narration: None,
                ledger_entries: vec![],
            },
        ];
        let april_sales = filter_daybook_lines(
            lines.clone(),
            Some("20260401"),
            Some("20260430"),
            Some("Sales"),
        );
        assert_eq!(april_sales.len(), 1);
        assert_eq!(april_sales[0].party.as_deref(), Some("Acme"));

        let payments = filter_daybook_lines(lines, Some("1-Apr-2026"), Some("30-Apr-2026"), Some("Payment"));
        assert_eq!(payments.len(), 1);
        assert_eq!(payments[0].voucher_type.as_deref(), Some("Payment"));
    }

    #[test]
    fn ping_xml_is_export_only() {
        let xml = build_ping_export(Some("Demo Co"));
        assert!(xml.contains("Export") || xml.contains("EXPORT"));
        assert!(!xml.to_lowercase().contains("import"));
        assert!(xml.contains("SVCURRENTCOMPANY"));
        assert!(xml.contains("Demo Co"));
    }

    #[test]
    fn parses_ledger_fixture() {
        let fixture = r#"<?xml version="1.0"?>
<ENVELOPE>
 <HEADER><STATUS>1</STATUS></HEADER>
 <BODY>
  <DATA>
   <COLLECTION>
    <LEDGER>
     <NAME>Cash</NAME>
     <PARENT>Cash-in-Hand</PARENT>
     <CLOSINGBALANCE>-15000.00</CLOSINGBALANCE>
    </LEDGER>
    <LEDGER>
     <NAME>Acme Pvt Ltd</NAME>
     <PARENT>Sundry Debtors</PARENT>
     <CLOSINGBALANCE>42000.50</CLOSINGBALANCE>
    </LEDGER>
   </COLLECTION>
  </DATA>
 </BODY>
</ENVELOPE>"#;
        let (rows, truncated) = parse_ledgers(fixture, 200);
        assert!(!truncated);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "Cash");
        assert_eq!(rows[1].closing_balance.as_deref(), Some("42000.50"));
    }

    #[test]
    fn parses_ledgers_with_attribute_tags() {
        let fixture = r#"
<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY><DATA><COLLECTION>
    <LEDGER NAME="3 A PHARMA" RESERVEDNAME="">
     <PARENT TYPE="String">Sundry Debtors</PARENT>
     <CLOSINGBALANCE TYPE="Amount">-50231.00</CLOSINGBALANCE>
    </LEDGER>
    <LEDGER NAME="Cash" RESERVEDNAME="">
     <PARENT TYPE="String">Cash-in-Hand</PARENT>
     <CLOSINGBALANCE TYPE="Amount"></CLOSINGBALANCE>
    </LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>"#;
        let (rows, _) = parse_ledgers(fixture, 200);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].name, "3 A PHARMA");
        assert_eq!(rows[0].parent.as_deref(), Some("Sundry Debtors"));
        assert_eq!(rows[0].closing_balance.as_deref(), Some("-50231.00"));
        assert_eq!(rows[1].closing_balance, None);
    }

    #[test]
    fn normalizes_multicurrency_closing_balance() {
        let fixture = r#"
<ENVELOPE><BODY><DATA><COLLECTION>
    <LEDGER NAME="3 A PHARMA" RESERVEDNAME="">
     <PARENT TYPE="String">Sundry Debtors</PARENT>
     <CLOSINGBALANCE TYPE="Amount">-$44524.70 @ ? 54/$ = -? 2404333.80</CLOSINGBALANCE>
    </LEDGER>
</COLLECTION></DATA></BODY></ENVELOPE>"#;
        let (rows, _) = parse_ledgers(fixture, 10);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].closing_balance.as_deref(), Some("-2404333.80"));
    }

    #[test]
    fn parses_trial_balance_dsp_format() {
        let fixture = r#"
<ENVELOPE>
 <DSPACCNAME>
  <DSPDISPNAME>Capital Account</DSPDISPNAME>
 </DSPACCNAME>
 <DSPACCINFO>
  <DSPCLDRAMT><DSPCLDRAMTA></DSPCLDRAMTA></DSPCLDRAMT>
  <DSPCLCRAMT><DSPCLCRAMTA>8582919.86</DSPCLCRAMTA></DSPCLCRAMT>
 </DSPACCINFO>
 <DSPACCNAME>
  <DSPDISPNAME>Fixed Assets</DSPDISPNAME>
 </DSPACCNAME>
 <DSPACCINFO>
  <DSPCLDRAMT><DSPCLDRAMTA>-1376244.00</DSPCLDRAMTA></DSPCLDRAMT>
  <DSPCLCRAMT><DSPCLCRAMTA></DSPCLCRAMTA></DSPCLCRAMT>
 </DSPACCINFO>
 <DSPACCNAME>
  <DSPDISPNAME>Profit &amp; Loss A/c</DSPDISPNAME>
 </DSPACCNAME>
 <DSPACCINFO>
  <DSPCLDRAMT><DSPCLDRAMTA>-3802919.86</DSPCLDRAMTA></DSPCLDRAMT>
  <DSPCLCRAMT><DSPCLCRAMTA></DSPCLCRAMTA></DSPCLCRAMT>
 </DSPACCINFO>
</ENVELOPE>"#;
        let (rows, _) = parse_trial_balance(fixture, 200);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].name, "Capital Account");
        assert_eq!(rows[0].credit.as_deref(), Some("8582919.86"));
        assert_eq!(rows[0].closing_balance.as_deref(), Some("8582919.86"));
        assert_eq!(rows[1].name, "Fixed Assets");
        assert_eq!(rows[1].debit.as_deref(), Some("-1376244.00"));
        assert_eq!(rows[2].name, "Profit & Loss A/c");
    }

    #[test]
    fn parses_daybook_vchtype_attr_and_entries() {
        let fixture = r#"
<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY>
<VOUCHER VCHTYPE="Journal" ACTION="Create">
 <DATE>20140409</DATE>
 <VOUCHERNUMBER>J-9</VOUCHERNUMBER>
 <PARTYLEDGERNAME>PRESENTS</PARTYLEDGERNAME>
 <NARRATION>towards purchase of T-Shirts</NARRATION>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>BUSINESS PROMOTION</LEDGERNAME>
  <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>
  <AMOUNT>-25557.00</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>PRESENTS</LEDGERNAME>
  <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
  <AMOUNT>25557.00</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
</VOUCHER>
</BODY></ENVELOPE>"#;
        let (lines, _) = parse_daybook(fixture, 100);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].voucher_type.as_deref(), Some("Journal"));
        assert_eq!(lines[0].voucher_number.as_deref(), Some("J-9"));
        assert_eq!(lines[0].party.as_deref(), Some("PRESENTS"));
        // First ledger leg is the expense side (-25557); abs-max keeps that magnitude/sign.
        assert_eq!(lines[0].amount.as_deref(), Some("-25557.00"));
        assert_eq!(lines[0].ledger_entries.len(), 2);
        assert_eq!(lines[0].ledger_entries[0].ledger, "BUSINESS PROMOTION");
        assert_eq!(lines[0].ledger_entries[0].is_deemed_positive, Some(true));
    }

    #[test]
    fn status0_is_not_ok_and_exposes_lineerror() {
        let fixture = include_str!("fixtures/export/error_status0.xml");
        assert!(!response_ok(fixture));
        assert_eq!(
            extract_lineerror(fixture).as_deref(),
            Some("Could not find Report")
        );
        assert!(tally_export_error(fixture).is_some());
    }

    #[test]
    fn parses_seed_fixture_ledgers_and_groups() {
        let ledgers = include_str!("fixtures/export/list_ledgers.xml");
        let (rows, _) = parse_ledgers(ledgers, 5000);
        assert!(rows.len() >= 10);
        assert!(rows.iter().any(|r| r.parent.as_deref() == Some("Sundry Debtors")
            || r.parent.as_ref().is_some_and(|p| p.contains("Debtors"))));

        let groups = include_str!("fixtures/export/list_groups.xml");
        let (grows, _) = parse_groups(groups, 500);
        assert!(grows.iter().any(|g| g.name == "Sundry Debtors"));
        assert!(grows.iter().any(|g| g.name.contains("Zone Debtors")));
    }

    #[test]
    fn parses_seed_fixture_daybook_multileg() {
        let daybook = include_str!("fixtures/export/daybook.xml");
        assert!(daybook.len() > 256 * 1024, "fixture should exercise large payloads");
        let (lines, truncated) = parse_daybook(daybook, 200);
        assert!(truncated, "medium seed daybook has >200 vouchers");
        assert_eq!(lines.len(), 200);
        let sample = lines.iter().find(|l| l.ledger_entries.len() >= 2).expect("legs");
        assert!(sample.voucher_number.is_some());
        assert!(sample.ledger_entries.len() >= 2);

        let (all, all_trunc) = parse_daybook(daybook, 5000);
        assert!(!all_trunc);
        assert!(all.len() > 200);
        assert!(all.iter().any(|l| l.ledger_entries.len() >= 4));
    }

    #[test]
    fn parses_seed_trial_balance_fixture() {
        let tb = include_str!("fixtures/export/trial_balance.xml");
        let (rows, _) = parse_trial_balance(tb, 50);
        assert!(rows.len() >= 5);
        assert!(rows.iter().any(|r| r.name.contains("Sales")));
    }

    #[test]
    fn balance_sheet_export_uses_catalog_id_and_display_dates() {
        let xml = build_balance_sheet_export(Some("NELA Seed Co"), Some("2026-04-01"), Some("2027-03-31"));
        assert!(xml.contains("<ID>Balance Sheet</ID>"));
        assert!(xml.contains("<TALLYREQUEST>Export</TALLYREQUEST>"));
        assert!(!xml.contains("Import"));
        assert!(xml.contains("<SVCURRENTCOMPANY>NELA Seed Co</SVCURRENTCOMPANY>"));
        assert!(xml.contains("<SVFROMDATE>1-Apr-2026</SVFROMDATE>"));
        assert!(xml.contains("<SVTODATE>31-Mar-2027</SVTODATE>"));
    }

    #[test]
    fn profit_and_loss_export_uses_catalog_id() {
        let xml = build_profit_and_loss_export(Some("NELA Seed Co"), None, None);
        assert!(xml.contains("<ID>Profit and Loss</ID>"));
        assert!(xml.contains("<TYPE>Data</TYPE>"));
        assert!(!xml.to_lowercase().contains("import"));
    }

    #[test]
    fn parses_balance_sheet_bsname_fixture() {
        let xml = include_str!("fixtures/export/balance_sheet.xml");
        let (rows, truncated) = parse_financial_statement(xml, 50);
        assert!(!truncated);
        assert_eq!(rows.len(), 6);
        assert_eq!(rows[0].name, "Capital Account");
        assert_eq!(rows[0].amount.as_deref(), Some("500000.00"));
        assert!(rows.iter().any(|r| r.name.contains("Profit")));
        let summary = summarize_balance_sheet(&rows);
        assert_eq!(summary.profit_and_loss_ac, Some(65000.0));
        assert_eq!(summary.profitable, Some(true));
    }

    #[test]
    fn parses_profit_and_loss_plamt_fixture() {
        let xml = include_str!("fixtures/export/profit_and_loss.xml");
        let (rows, _) = parse_financial_statement(xml, 50);
        assert_eq!(rows.len(), 5);
        assert!(rows.iter().any(|r| r.name == "Sales Accounts"));
        let summary = summarize_profit_and_loss(&rows);
        assert_eq!(summary.gross_profit, Some(130000.0));
        assert_eq!(summary.net_profit, Some(65000.0));
        assert_eq!(summary.profitable, Some(true));
    }

    #[test]
    fn parses_dsp_style_statement_via_trial_balance_shape() {
        let tb = include_str!("fixtures/export/trial_balance.xml");
        let (rows, _) = parse_financial_statement(tb, 50);
        assert!(rows.len() >= 5);
        assert!(rows.iter().any(|r| r.name.contains("Sales")));
        assert!(rows.iter().any(|r| r.amount.is_some()));
    }

    #[test]
    fn nett_loss_line_is_not_profitable() {
        let xml = r#"
<ENVELOPE><BODY>
  <BSNAME><DSPACCNAME><DSPDISPNAME>Nett Loss</DSPDISPNAME></DSPACCNAME></BSNAME>
  <BSAMT><PLAMT>12000.00</PLAMT></BSAMT>
</BODY></ENVELOPE>"#;
        let (rows, _) = parse_financial_statement(xml, 10);
        let summary = summarize_profit_and_loss(&rows);
        assert_eq!(summary.profitable, Some(false));
    }

    #[test]
    fn parses_bills_allocations() {
        let fixture = r#"
<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY>
 <BILLALLOCATIONS.LIST>
  <NAME>INV-100</NAME>
  <LEDGERNAME>Acme Traders</LEDGERNAME>
  <AMOUNT>11800.00</AMOUNT>
  <BILLDATE>20260415</BILLDATE>
 </BILLALLOCATIONS.LIST>
</BODY></ENVELOPE>"#;
        let (rows, _) = parse_bills(fixture, 50);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].bill_ref.as_deref(), Some("INV-100"));
        assert_eq!(rows[0].party.as_deref(), Some("Acme Traders"));
    }

    #[test]
    fn parses_bills_receivable_billfixed() {
        let fixture = r#"
<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY>
 <BILLFIXED>
  <BILLDATE>1-Apr-26</BILLDATE>
  <BILLREF>BILL-PROBE-1</BILLREF>
  <BILLPARTY>AR Direct Test</BILLPARTY>
 </BILLFIXED>
 <BILLCL>-1180.00</BILLCL>
 <BILLDUE>1-Apr-26</BILLDUE>
 <BILLFIXED>
  <BILLDATE>1-May-26</BILLDATE>
  <BILLREF>BW-SS-000001</BILLREF>
  <BILLPARTY>AR-Acme Traders 50001</BILLPARTY>
 </BILLFIXED>
 <BILLCL>-23600.00</BILLCL>
 <BILLDUE>1-May-26</BILLDUE>
</BODY></ENVELOPE>"#;
        let (rows, _) = parse_bills(fixture, 50);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].bill_ref.as_deref(), Some("BILL-PROBE-1"));
        assert_eq!(rows[0].party.as_deref(), Some("AR Direct Test"));
        assert_eq!(rows[0].amount.as_deref(), Some("-1180.00"));
        assert_eq!(rows[1].bill_ref.as_deref(), Some("BW-SS-000001"));
    }

    #[test]
    fn max_response_bytes_raised_for_seed_daybooks() {
        assert!(MAX_RESPONSE_BYTES >= 8 * 1024 * 1024);
    }

    #[test]
    fn groups_export_xml_is_export_only() {
        let xml = build_list_groups_export(Some("NELA Seed Co"));
        assert!(xml.contains("List of Groups"));
        assert!(!xml.to_lowercase().contains("import"));
    }

    #[test]
    fn outstanding_ledgers_export_walks_nested_groups() {
        let xml = build_list_ledgers_export(Some("NELA Seed Co"), Some("Sundry Debtors"));
        assert!(xml.contains("<CHILDOF>Sundry Debtors</CHILDOF>"));
        assert!(xml.contains("<BELONGSTO>Yes</BELONGSTO>"));
    }

    #[test]
    fn parses_daybook_fixture() {
        let fixture = r#"
<ENVELOPE><HEADER><STATUS>1</STATUS></HEADER><BODY>
<VOUCHER>
 <DATE>20260401</DATE>
 <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
 <PARTYLEDGERNAME>Acme Pvt Ltd</PARTYLEDGERNAME>
 <AMOUNT>10000</AMOUNT>
</VOUCHER>
<VOUCHER>
 <DATE>20260402</DATE>
 <VOUCHERTYPENAME>Payment</VOUCHERTYPENAME>
 <PARTYLEDGERNAME>Vendor X</PARTYLEDGERNAME>
 <AMOUNT>-2500</AMOUNT>
</VOUCHER>
</BODY></ENVELOPE>"#;
        let (lines, _) = parse_daybook(fixture, 100);
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0].voucher_type.as_deref(), Some("Sales"));
    }

    #[test]
    fn summarizes_sales_by_day_and_party() {
        let lines = vec![
            DaybookLine {
                date: Some("20260401".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: None,
                party: Some("Acme".into()),
                amount: Some("10000".into()),
                narration: None,
                ledger_entries: vec![],
            },
            DaybookLine {
                date: Some("20260401".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: None,
                party: Some("Beta".into()),
                amount: Some("5000".into()),
                narration: None,
                ledger_entries: vec![],
            },
            DaybookLine {
                date: Some("20260402".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: None,
                party: Some("Acme".into()),
                amount: Some("2000".into()),
                narration: None,
                ledger_entries: vec![],
            },
        ];
        let summary = summarize_sales_lines(&lines);
        assert_eq!(summary.voucher_count, 3);
        assert_eq!(summary.party_count, 2);
        assert!((summary.total - 17000.0).abs() < 0.01);
        assert_eq!(summary.by_day.len(), 2);
        assert_eq!(summary.by_day[0].name, "2026-04-01");
        assert!((summary.by_day[0].amount - 15000.0).abs() < 0.01);
        assert_eq!(summary.by_party[0].name, "Acme");
        assert!((summary.by_party[0].amount - 12000.0).abs() < 0.01);
    }

    #[test]
    fn sales_summary_uses_all_filtered_lines_before_chat_cap() {
        let lines: Vec<DaybookLine> = (0..5)
            .map(|i| DaybookLine {
                date: Some(format!("2026040{}", i + 1)),
                voucher_type: Some("Sales".into()),
                voucher_number: None,
                party: Some("Acme".into()),
                amount: Some("1000".into()),
                narration: None,
                ledger_entries: vec![],
            })
            .collect();
        let (capped, summary, truncated) = cap_sales_lines(lines, 2);
        assert!(truncated);
        assert_eq!(capped.len(), 2);
        assert_eq!(summary.voucher_count, 5);
        assert!((summary.total - 5000.0).abs() < 0.01);
    }

    #[test]
    fn sales_export_fetches_ledger_names_without_full_legs() {
        let xml = build_sales_export(Some("NELA Seed Co"), Some("2026-04-01"), Some("2026-12-24"));
        assert!(xml.contains(r#"$VoucherTypeName = "Sales""#));
        assert!(xml.contains(
            "<FETCH>Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Amount, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount</FETCH>"
        ));
        assert!(!xml.contains("Narration, Amount, AllLedgerEntries</FETCH>"));
        assert!(!xml.to_lowercase().contains("import"));
    }

    #[test]
    fn sales_summary_splits_export_and_domestic_ledgers() {
        let lines = vec![
            DaybookLine {
                date: Some("20260401".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: None,
                party: Some("Acme".into()),
                amount: Some("1000".into()),
                narration: None,
                ledger_entries: vec![LedgerEntryLeg {
                    ledger: "Sales".into(),
                    amount: Some("900".into()),
                    is_deemed_positive: Some(false),
                }],
            },
            DaybookLine {
                date: Some("20260402".into()),
                voucher_type: Some("Sales".into()),
                voucher_number: None,
                party: Some("INTL Euro".into()),
                amount: Some("2500".into()),
                narration: None,
                ledger_entries: vec![LedgerEntryLeg {
                    ledger: "Sales - Export".into(),
                    amount: Some("2200".into()),
                    is_deemed_positive: Some(false),
                }],
            },
        ];
        let summary = summarize_sales_lines(&lines);
        assert!((summary.total - 3500.0).abs() < 0.01);
        assert!((summary.domestic_total - 1000.0).abs() < 0.01);
        assert!((summary.export_total - 2500.0).abs() < 0.01);
        assert_eq!(summary.domestic_voucher_count, 1);
        assert_eq!(summary.export_voucher_count, 1);
        assert_eq!(summary.by_day_export.len(), 1);
        assert_eq!(summary.by_day_export[0].name, "2026-04-02");
        assert_eq!(summary.by_month.len(), 1);
        assert_eq!(summary.by_month[0].name, "2026-04");
        assert!((summary.by_month_export[0].amount - 2500.0).abs() < 0.01);
        assert!((summary.by_month_domestic[0].amount - 1000.0).abs() < 0.01);
        assert_eq!(summary.by_party.len(), 2);
    }

    #[test]
    fn parses_sales_export_ledger_names_from_voucher_xml() {
        let xml = r#"
<ENVELOPE><BODY><DATA><COLLECTION>
<VOUCHER>
 <DATE>20260401</DATE>
 <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
 <PARTYLEDGERNAME>INTL Euro Stores BV</PARTYLEDGERNAME>
 <AMOUNT>-1180.00</AMOUNT>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>INTL Euro Stores BV</LEDGERNAME>
  <AMOUNT>-1180.00</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>Sales - Export</LEDGERNAME>
  <AMOUNT>1000.00</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
 <ALLLEDGERENTRIES.LIST>
  <LEDGERNAME>IGST</LEDGERNAME>
  <AMOUNT>180.00</AMOUNT>
 </ALLLEDGERENTRIES.LIST>
</VOUCHER>
</COLLECTION></DATA></BODY></ENVELOPE>
"#;
        let (lines, _) = parse_daybook(xml, 10);
        assert_eq!(lines.len(), 1);
        assert!(lines[0]
            .ledger_entries
            .iter()
            .any(|leg| leg.ledger == "Sales - Export"));
        let summary = summarize_sales_lines(&lines);
        assert_eq!(summary.export_voucher_count, 1);
        assert!((summary.export_total - 1180.0).abs() < 0.01);
    }

    #[test]
    fn detects_cash_movement_voucher_types() {
        assert!(is_cash_movement_type(Some("Payment")));
        assert!(is_cash_movement_type(Some("Receipt")));
        assert!(is_cash_movement_type(Some("Contra")));
        assert!(!is_cash_movement_type(Some("Sales")));
        assert!(!is_cash_movement_type(None));
    }

    #[test]
    fn parses_amount_with_multicurrency_suffix() {
        assert!((parse_amount_f64(Some("10000.50")) - 10000.50).abs() < 0.01);
        assert!(
            (parse_amount_f64(Some("-$44524.70 @ ? 54/$ = -? 2404333.80")).abs() - 2404333.80).abs()
                < 0.01
        );
    }
}
