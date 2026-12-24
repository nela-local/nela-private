//! Live Tally E2E goldens. Enabled with `--features live-tally-e2e` and
//! `NELA_TALLY_E2E=1`. Invoked as ignored tests by tools/tally-e2e.

use super::*;
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::Mutex;

static RESULT_CASES: Mutex<Vec<Value>> = Mutex::new(Vec::new());
static GROUND_TRUTH: Mutex<Option<Map<String, Value>>> = Mutex::new(None);

fn env_on() -> bool {
    matches!(
        std::env::var("NELA_TALLY_E2E").as_deref(),
        Ok("1") | Ok("true") | Ok("TRUE") | Ok("yes")
    )
}

fn host() -> String {
    std::env::var("NELA_TALLY_E2E_HOST").unwrap_or_else(|_| "127.0.0.1".into())
}

fn port() -> u16 {
    std::env::var("NELA_TALLY_E2E_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(9000)
}

fn company() -> String {
    std::env::var("NELA_TALLY_E2E_COMPANY").unwrap_or_else(|_| "NELA Seed Co".into())
}

fn out_dir() -> PathBuf {
    std::env::var("NELA_TALLY_E2E_OUT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("nela-tally-e2e"))
}

fn record(case: Value) {
    if let Ok(mut g) = RESULT_CASES.lock() {
        g.push(case);
    }
}

fn set_gt(key: &str, val: Value) {
    if let Ok(mut g) = GROUND_TRUTH.lock() {
        let map = g.get_or_insert_with(Map::new);
        map.insert(key.to_string(), val);
    }
}

fn parse_num_abs(raw: Option<&str>) -> Option<f64> {
    let s = raw?.trim();
    if s.is_empty() {
        return None;
    }
    let cleaned: String = s
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
        .collect();
    cleaned.parse::<f64>().ok().map(|v| v.abs())
}

fn max_ledger_abs(rows: &[LedgerRow]) -> Option<f64> {
    rows.iter()
        .flat_map(|r| {
            [
                parse_num_abs(r.closing_balance.as_deref()),
                parse_num_abs(r.debit.as_deref()),
                parse_num_abs(r.credit.as_deref()),
            ]
        })
        .flatten()
        .filter(|v| *v > 0.0)
        .fold(None, |acc, v| Some(acc.map_or(v, |m: f64| m.max(v))))
}

fn flush_results() {
    let dir = out_dir();
    let _ = std::fs::create_dir_all(&dir);
    let cases = RESULT_CASES.lock().ok().map(|g| g.clone()).unwrap_or_default();
    let gt = GROUND_TRUTH
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default();
    let payload = json!({
        "ok": cases.iter().all(|c| c.get("status") == Some(&json!("pass"))
            || c.get("status") == Some(&json!("skipped"))),
        "cases": cases,
        "ground_truth": gt,
    });
    let _ = std::fs::write(
        dir.join("layer1_results.json"),
        serde_json::to_string_pretty(&payload).unwrap_or_else(|_| "{}".into()),
    );
}

fn temp_app_data() -> PathBuf {
    let dir = out_dir().join("appdata");
    let _ = std::fs::create_dir_all(&dir);
    set_app_data_dir(dir.clone());
    dir
}

fn pass(surface: &str, detail: Value) {
    record(json!({
        "id": surface,
        "surface": surface,
        "status": "pass",
        "detail": detail,
    }));
}

fn fail(surface: &str, error: impl Into<String>, detail: Value) {
    record(json!({
        "id": surface,
        "surface": surface,
        "status": "fail",
        "error": error.into(),
        "detail": detail,
    }));
}

#[tokio::test]
#[ignore = "live Tally — set NELA_TALLY_E2E=1"]
async fn live_export_surface_goldens() {
    if !env_on() {
        eprintln!("skip: NELA_TALLY_E2E not set");
        return;
    }
    let _ = temp_app_data();
    let host = host();
    let port = port();
    let company = company();

    // Light port probe: hit only the configured port (full scan_ports hammers Wine Tally).
    {
        let xml = build_ping_export(None);
        match tally_http_probe(&host, port, &xml).await {
            Ok(body) if looks_like_tally_response(&body) => {
                pass("scan_ports", json!({ "ports": [port], "mode": "single_port_probe" }));
            }
            Ok(_) => fail(
                "scan_ports",
                format!("port {port} responded but not like Tally XML"),
                json!({ "port": port }),
            ),
            Err(e) => fail("scan_ports", e, json!({ "port": port })),
        }
    }

    // connect
    match connect(host.clone(), port, Some(company.clone())).await {
        Ok(st) if st.connected => {
            if let Some(ref c) = st.company {
                set_gt("company", json!(c));
            }
            pass(
                "connect",
                json!({ "company": st.company, "host": st.host, "port": st.port }),
            );
        }
        Ok(st) => fail(
            "connect",
            st.last_error.unwrap_or_else(|| "not connected".into()),
            json!({ "status": { "connected": st.connected, "company": st.company } }),
        ),
        Err(e) => fail("connect", e, json!({})),
    }

    // status
    match status() {
        Ok(st) if st.connected => pass("status", json!({ "company": st.company })),
        Ok(st) => fail("status", "expected connected", json!({ "connected": st.connected })),
        Err(e) => fail("status", e, json!({})),
    }

    // ping
    match ping().await {
        Ok(st) if st.connected && st.last_error.is_none() => {
            pass("ping", json!({ "company": st.company }));
        }
        Ok(st) => fail(
            "ping",
            st.last_error.unwrap_or_else(|| "ping failed".into()),
            json!({ "connected": st.connected }),
        ),
        Err(e) => fail("ping", e, json!({})),
    }

    // list_ledgers (plus Sundry Debtors group snapshot for live Layer 2 GT)
    match list_ledgers(None, Some(50)).await {
        Ok(r) if r.ok && !r.ledgers.is_empty() => {
            pass(
                "list_ledgers",
                json!({ "count": r.ledgers.len(), "sample": r.ledgers.first().map(|l| &l.name) }),
            );
        }
        Ok(r) => fail(
            "list_ledgers",
            r.error.unwrap_or_else(|| "empty ledgers".into()),
            json!({ "ok": r.ok, "count": r.ledgers.len() }),
        ),
        Err(e) => fail("list_ledgers", e, json!({})),
    }
    // Match `executeTallyListLedgers` default `maxRows = 100` so the top balance in
    // the default 100-row slice is always present whether the LLM uses 100, 200, or full export.
    if let Ok(debtors_res) = list_ledgers(Some("Sundry Debtors".into()), Some(100)).await {
        if debtors_res.ok {
            if let Some(top_abs) = max_ledger_abs(&debtors_res.ledgers) {
                set_gt("debtors_top1_abs", json!(top_abs));
            }
        }
    }

    // list_groups
    match list_groups(Some(100)).await {
        Ok(r) if r.ok && !r.groups.is_empty() => {
            pass("list_groups", json!({ "count": r.groups.len() }));
        }
        Ok(r) => fail(
            "list_groups",
            r.error.unwrap_or_else(|| "empty groups".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("list_groups", e, json!({})),
    }

    // trial_balance
    match trial_balance(None, None, Some(150)).await {
        Ok(r) if r.ok && !r.rows.is_empty() => {
            if let Some(tb_max) = max_ledger_abs(&r.rows) {
                set_gt("tb_top_abs", json!(tb_max));
            }
            set_gt("tb_row_count", json!(r.rows.len()));
            pass("trial_balance", json!({ "rows": r.rows.len() }));
        }
        Ok(r) => fail(
            "trial_balance",
            r.error.unwrap_or_else(|| "empty TB".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("trial_balance", e, json!({})),
    }

    // daybook
    match daybook(None, None, None, Some(50)).await {
        Ok(r) if r.ok => {
            pass(
                "daybook",
                json!({ "lines": r.lines.len(), "truncated": r.truncated }),
            );
        }
        Ok(r) => fail(
            "daybook",
            r.error.unwrap_or_else(|| "daybook failed".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("daybook", e, json!({})),
    }

    // bills (best-effort; may be empty without bill-wise)
    match bills("receivable", None, None, Some(50)).await {
        Ok(r) if r.ok => {
            pass(
                "bills",
                json!({ "count": r.bills.len(), "report": r.report }),
            );
        }
        Ok(r) => fail(
            "bills",
            r.error.unwrap_or_else(|| "bills failed".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("bills", e, json!({})),
    }

    // outstanding
    match outstanding(Some(40)).await {
        Ok(r) if r.ok => {
            if let Some(top_recv) = max_ledger_abs(&r.receivables.ledgers) {
                set_gt("outstanding_top_debtor_abs", json!(top_recv));
            }
            if let Some(top_pay) = max_ledger_abs(&r.payables.ledgers) {
                set_gt("outstanding_top_creditor_abs", json!(top_pay));
            }
            pass(
                "outstanding",
                json!({
                    "receivables_count": r.receivables.count,
                    "payables_count": r.payables.count,
                    "receivables_group": r.receivables.group,
                    "payables_group": r.payables.group,
                }),
            );
        }
        Ok(r) => fail(
            "outstanding",
            r.error.unwrap_or_else(|| "outstanding failed".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("outstanding", e, json!({})),
    }

    // sales
    match sales(None, None, Some(80)).await {
        Ok(r) if r.ok => {
            set_gt("sales_sample_total_abs", json!(r.summary.total.abs()));
            pass(
                "sales",
                json!({
                    "voucher_count": r.summary.voucher_count,
                    "total": r.summary.total,
                    "lines": r.lines.len(),
                }),
            );
        }
        Ok(r) => fail(
            "sales",
            r.error.unwrap_or_else(|| "sales failed".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("sales", e, json!({})),
    }

    // cash_bank
    match cash_bank(None, None, Some(80)).await {
        Ok(r) if r.ok => {
            set_gt("cash_total_abs", json!(r.cash.total.abs()));
            set_gt("bank_total_abs", json!(r.bank.total.abs()));
            pass(
                "cash_bank",
                json!({
                    "cash_total": r.cash.total,
                    "bank_total": r.bank.total,
                    "movement": r.movement.len(),
                }),
            );
        }
        Ok(r) => fail(
            "cash_bank",
            r.error.unwrap_or_else(|| "cash_bank failed".into()),
            json!({ "ok": r.ok }),
        ),
        Err(e) => fail("cash_bank", e, json!({})),
    }

    // disconnect
    match disconnect() {
        Ok(st) if !st.connected => pass("disconnect", json!({})),
        Ok(st) => fail(
            "disconnect",
            "still connected after disconnect",
            json!({ "connected": st.connected }),
        ),
        Err(e) => fail("disconnect", e, json!({})),
    }

    flush_results();

    let cases = RESULT_CASES.lock().unwrap().clone();
    let failed: Vec<_> = cases
        .iter()
        .filter(|c| c.get("status") == Some(&json!("fail")))
        .collect();
    assert!(
        failed.is_empty(),
        "live e2e failures: {}",
        serde_json::to_string_pretty(&failed).unwrap_or_default()
    );
}
