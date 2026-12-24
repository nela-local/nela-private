//! Tally connector Tauri commands (read-only localhost XML HTTP).

use crate::connectors::tally::{
    self, TallyBillsResult, TallyCashBankResult, TallyDaybookResult, TallyGroupsResult,
    TallyLedgersResult, TallyOutstandingResult, TallySalesResult, TallyScanResult, TallyStatementResult,
    TallyStatus, TallyTrialBalanceResult,
};
use tauri::{AppHandle, Manager};

fn bind_app_data(app: &AppHandle) -> Result<(), String> {
    // Prefer active workspace cache so Tally config never spills across workspaces.
    if let Some(ws) = app.try_state::<crate::commands::workspace::WorkspaceState>() {
        if let Ok(dir) = ws.0.active_connectors_root() {
            tally::set_app_data_dir(dir);
            return Ok(());
        }
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|_| "Could not open app data on this device.".to_string())?;
    std::fs::create_dir_all(&dir)
        .map_err(|_| "Could not open app data on this device.".to_string())?;
    tally::set_app_data_dir(dir);
    Ok(())
}

#[tauri::command]
pub fn tally_status(app: AppHandle) -> Result<TallyStatus, String> {
    bind_app_data(&app)?;
    tally::status()
}

#[tauri::command]
pub async fn tally_connect(
    app: AppHandle,
    host: String,
    port: u16,
    company: Option<String>,
) -> Result<TallyStatus, String> {
    bind_app_data(&app)?;
    tally::connect(host, port, company).await
}

#[tauri::command]
pub async fn tally_restart(
    app: AppHandle,
    host: String,
    port: u16,
    company: Option<String>,
) -> Result<TallyStatus, String> {
    bind_app_data(&app)?;
    tally::restart_session(&host, port).await?;
    tally::connect(host, port, company).await
}

#[tauri::command]
pub async fn tally_disconnect(app: AppHandle) -> Result<TallyStatus, String> {
    bind_app_data(&app)?;
    tally::disconnect()
}

#[tauri::command]
pub async fn tally_ping(app: AppHandle) -> Result<TallyStatus, String> {
    bind_app_data(&app)?;
    let status = tally::ping().await?;
    // Tally closing can leave the WebKit view blank. Stretch it again once we know.
    if !status.connected {
        #[cfg(target_os = "linux")]
        repaint_linux_webview(&app);
    }
    Ok(status)
}

#[cfg(target_os = "linux")]
fn repaint_linux_webview(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let size = window
        .inner_size()
        .unwrap_or(tauri::PhysicalSize::new(1100, 720));
    let webview: &tauri::Webview<_> = window.as_ref();
    let _ = webview.set_bounds(tauri::Rect {
        position: tauri::PhysicalPosition::new(0, 0).into(),
        size: tauri::PhysicalSize::new(size.width.max(640), size.height.max(480)).into(),
    });
}

#[tauri::command]
pub async fn tally_scan_ports(
    app: AppHandle,
    host: Option<String>,
) -> Result<TallyScanResult, String> {
    bind_app_data(&app)?;
    tally::scan_ports(host).await
}

#[tauri::command]
pub async fn tally_list_ledgers(
    app: AppHandle,
    group: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyLedgersResult, String> {
    bind_app_data(&app)?;
    tally::list_ledgers(group, max_rows).await
}

#[tauri::command]
pub async fn tally_list_groups(
    app: AppHandle,
    max_rows: Option<usize>,
) -> Result<TallyGroupsResult, String> {
    bind_app_data(&app)?;
    tally::list_groups(max_rows).await
}

#[tauri::command]
pub async fn tally_bills(
    app: AppHandle,
    report: Option<String>,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyBillsResult, String> {
    bind_app_data(&app)?;
    let report = report.unwrap_or_else(|| "receivable".into());
    tally::bills(&report, from_date, to_date, max_rows).await
}

#[tauri::command]
pub async fn tally_trial_balance(
    app: AppHandle,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyTrialBalanceResult, String> {
    bind_app_data(&app)?;
    tally::trial_balance(from_date, to_date, max_rows).await
}

#[tauri::command]
pub async fn tally_balance_sheet(
    app: AppHandle,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyStatementResult, String> {
    bind_app_data(&app)?;
    tally::balance_sheet(from_date, to_date, max_rows).await
}

#[tauri::command]
pub async fn tally_profit_and_loss(
    app: AppHandle,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyStatementResult, String> {
    bind_app_data(&app)?;
    tally::profit_and_loss(from_date, to_date, max_rows).await
}

#[tauri::command]
pub async fn tally_daybook(
    app: AppHandle,
    from_date: Option<String>,
    to_date: Option<String>,
    voucher_type: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyDaybookResult, String> {
    bind_app_data(&app)?;
    tally::daybook(from_date, to_date, voucher_type, max_rows).await
}

#[tauri::command]
pub async fn tally_outstanding(
    app: AppHandle,
    max_rows: Option<usize>,
) -> Result<TallyOutstandingResult, String> {
    bind_app_data(&app)?;
    tally::outstanding(max_rows).await
}

#[tauri::command]
pub async fn tally_sales(
    app: AppHandle,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallySalesResult, String> {
    bind_app_data(&app)?;
    tally::sales(from_date, to_date, max_rows).await
}

#[tauri::command]
pub async fn tally_cash_bank(
    app: AppHandle,
    from_date: Option<String>,
    to_date: Option<String>,
    max_rows: Option<usize>,
) -> Result<TallyCashBankResult, String> {
    bind_app_data(&app)?;
    tally::cash_bank(from_date, to_date, max_rows).await
}
