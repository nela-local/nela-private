//! Start local TallyPrime when Connect is clicked.
//!
//! The XML port lives inside `tally.exe`. This module can launch that process
//! minimized, patch only the missing `Client Server` / `ServerPort` lines, and
//! wait until a company is actually loaded. It never stores TallyVault passwords
//! and never hides the Tally window.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use super::http::{ensure_localhost, tally_http_company_check};
use super::parse::{extract_lineerror, parse_active_company, parse_ledgers};
use super::xml::build_ping_export;

const RAISE_AFTER: Duration = Duration::from_secs(15);
const START_TIMEOUT: Duration = Duration::from_secs(45);
const ALREADY_RUNNING_WAIT: Duration = Duration::from_secs(15);
const POLL_EVERY: Duration = Duration::from_secs(1);

const RESTART_PROMPT: &str = "Tally is already open, but XML access isn't active yet. Restart Tally to connect?";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionPrep {
    Ready,
    NeedsRestart(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Probe {
    Loaded(String),
    ListeningNoCompany,
    Unreachable,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IniPatch {
    pub text: String,
    pub changed: bool,
}

/// Insert or correct only `Client Server` and, when missing, `ServerPort`.
/// Every other line, including `Data=` and `Load=`, is copied unchanged.
pub fn patch_tally_ini(text: &str, port: u16) -> IniPatch {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let mut changed = false;
    let mut saw_client_server = false;
    let mut saw_server_port = false;
    let mut out: Vec<String> = Vec::new();

    for line in text.split('\n') {
        let raw = line.strip_suffix('\r').unwrap_or(line);
        if let Some((key, value)) = ini_key_value(raw) {
            let norm = normalize_ini_key(key);
            if norm == "clientserver" {
                saw_client_server = true;
                if !client_server_serves_xml(value) {
                    out.push(format!("{key}=Both"));
                    changed = true;
                    continue;
                }
            } else if norm == "serverport" {
                saw_server_port = true;
            }
        }
        out.push(raw.to_string());
    }

    if !saw_client_server {
        out.push("Client Server=Both".to_string());
        changed = true;
    }
    if !saw_server_port {
        out.push(format!("ServerPort={port}"));
        changed = true;
    }

    let mut joined = out.join(newline);
    if text.ends_with('\n') || changed {
        if !joined.ends_with('\n') {
            joined.push_str(newline);
        }
    }
    IniPatch {
        text: joined,
        changed,
    }
}

pub fn ini_server_port(text: &str) -> Option<u16> {
    for line in text.lines() {
        if let Some((key, value)) = ini_key_value(line) {
            if normalize_ini_key(key) == "serverport" {
                return value.parse().ok();
            }
        }
    }
    None
}

fn ini_key_value(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with(';') {
        return None;
    }
    let (key, value) = trimmed.split_once('=')?;
    Some((key.trim(), value.trim()))
}

fn normalize_ini_key(key: &str) -> String {
    key.chars()
        .filter(|c| !c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

fn client_server_serves_xml(value: &str) -> bool {
    let v = value.trim();
    v.eq_ignore_ascii_case("both") || v.eq_ignore_ascii_case("server")
}

pub async fn prepare_session(host: &str, port: u16) -> Result<SessionPrep, String> {
    ensure_localhost(host)?;
    match probe_company(host, port).await {
        Probe::Loaded(_) => Ok(SessionPrep::Ready),
        Probe::ListeningNoCompany => {
            match wait_for_company(host, port, RAISE_AFTER, false).await? {
                CompanyWait::Ready => Ok(SessionPrep::Ready),
                CompanyWait::StillDown => Err(
                    "Tally is open on the company list. Select the company in that window, then connect again."
                        .into(),
                ),
            }
        }
        Probe::Unreachable => {
            if tally_process_running() {
                match wait_for_company(host, port, ALREADY_RUNNING_WAIT, false).await? {
                    CompanyWait::Ready => Ok(SessionPrep::Ready),
                    CompanyWait::StillDown => {
                        raise_tally_window();
                        Ok(SessionPrep::NeedsRestart(RESTART_PROMPT.into()))
                    }
                }
            } else {
                start_and_wait(host, port).await
            }
        }
    }
}

/// Close Tally, patch `tally.ini` after it exits, then start it again.
pub async fn restart_session(host: &str, port: u16) -> Result<(), String> {
    ensure_localhost(host)?;
    let exe = discover_tally_exe(port)?;
    stop_tally_processes()?;
    let deadline = std::time::Instant::now() + Duration::from_secs(6);
    while tally_process_running() && std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    if tally_process_running() {
        force_stop_tally();
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    if tally_process_running() {
        return Err(
            "Tally is still running. Close it, then try restart again.".into(),
        );
    }
    patch_ini_beside(&exe, port)?;
    spawn_minimized(&exe)?;
    match wait_for_company(host, port, START_TIMEOUT, true).await? {
        CompanyWait::Ready => Ok(()),
        CompanyWait::StillDown => Err(
            "Tally was restarted, but the XML port still isn't answering. Use the Tally window to finish login or company selection, then connect again."
                .into(),
        ),
    }
}

async fn start_and_wait(host: &str, port: u16) -> Result<SessionPrep, String> {
    let exe = discover_tally_exe(port)?;
    patch_ini_beside(&exe, port)?;
    spawn_minimized(&exe)?;
    match wait_for_company(host, port, START_TIMEOUT, true).await? {
        CompanyWait::Ready => Ok(SessionPrep::Ready),
        CompanyWait::StillDown => Err(
            "Tally started, but the XML port never opened. Use the Tally window to finish login or company selection, then connect again."
                .into(),
        ),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CompanyWait {
    Ready,
    StillDown,
}

async fn wait_for_company(
    host: &str,
    port: u16,
    timeout: Duration,
    minimize_once: bool,
) -> Result<CompanyWait, String> {
    let started = std::time::Instant::now();
    let mut raised = false;
    let mut minimized = false;
    let mut saw_open_port = false;
    loop {
        match probe_company(host, port).await {
            Probe::Loaded(_) => return Ok(CompanyWait::Ready),
            Probe::ListeningNoCompany => saw_open_port = true,
            Probe::Unreachable if started.elapsed() >= timeout => {
                if !raised {
                    raise_tally_window();
                }
                return Ok(CompanyWait::StillDown);
            }
            Probe::Unreachable => {}
        }
        if minimize_once && !minimized && started.elapsed() >= Duration::from_secs(2) {
            minimize_tally_window();
            minimized = true;
        }
        if !raised && started.elapsed() >= RAISE_AFTER {
            raise_tally_window();
            raised = true;
        }
        if started.elapsed() >= timeout {
            raise_tally_window();
            if saw_open_port {
                return Err(
                    "Tally is open on the company list. Select the company in that window, then connect again."
                        .into(),
                );
            }
            return Err(
                "Tally started, but no company finished loading. Use the Tally window to sign in or select the company, then connect again."
                    .into(),
            );
        }
        tokio::time::sleep(POLL_EVERY).await;
    }
}

async fn probe_company(host: &str, port: u16) -> Probe {
    // Built-in "List of Ledgers" only. A made-up report name makes Tally open
    // an "Error in TDL / Could not find description" dialog.
    match tally_http_company_check(host, port, &build_ping_export(None)).await {
        Err(_) => Probe::Unreachable,
        Ok(body) => {
            if extract_lineerror(&body).is_some() {
                return Probe::ListeningNoCompany;
            }
            let (rows, _) = parse_ledgers(&body, 1);
            if rows.is_empty() {
                Probe::ListeningNoCompany
            } else {
                Probe::Loaded(parse_active_company(&body).unwrap_or_else(|| "loaded".into()))
            }
        }
    }
}

fn patch_ini_beside(exe: &Path, port: u16) -> Result<(), String> {
    let ini = exe.with_file_name("tally.ini");
    if !ini.is_file() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&ini)
        .map_err(|e| format!("Couldn't read {}: {e}", ini.display()))?;
    let patched = patch_tally_ini(&raw, port);
    if patched.changed {
        std::fs::write(&ini, patched.text)
            .map_err(|e| format!("Couldn't update {}: {e}", ini.display()))?;
    }
    Ok(())
}

pub fn discover_tally_exe(preferred_port: u16) -> Result<PathBuf, String> {
    if let Some(from_env) = std::env::var("NELA_TALLY_EXE")
        .ok()
        .map(PathBuf::from)
        .filter(|p| p.is_file())
    {
        return Ok(from_env);
    }
    let mut found: Vec<PathBuf> = Vec::new();
    for root in tally_search_roots() {
        collect_tally_exes(&root, &mut found, 0);
    }
    found.sort();
    found.dedup();
    let best = found
        .into_iter()
        .max_by_key(|exe| score_install(exe, preferred_port));
    best.ok_or_else(|| {
        "Tally isn't running, and NELA couldn't find tally.exe. Open TallyPrime, load the company, then connect."
            .into()
    })
}

fn score_install(exe: &Path, preferred_port: u16) -> i32 {
    let mut score = 0;
    let path = exe.to_string_lossy().to_lowercase();
    if path.contains(" (1)") || path.contains(" copy") {
        score -= 2;
    }
    let ini = exe.with_file_name("tally.ini");
    if let Ok(text) = std::fs::read_to_string(&ini) {
        score += 2;
        if ini_server_port(&text) == Some(preferred_port) {
            score += 3;
        }
        if text.lines().any(|line| {
            ini_key_value(line)
                .map(|(k, v)| normalize_ini_key(k) == "clientserver" && client_server_serves_xml(v))
                .unwrap_or(false)
        }) {
            score += 1;
        }
    }
    score
}

fn tally_search_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(prefix) = std::env::var("WINEPREFIX") {
        roots.push(PathBuf::from(prefix).join("drive_c"));
    }
    roots.push(PathBuf::from(
        std::env::var("HOME").unwrap_or_else(|_| "/tmp".into()),
    ).join(".wine/drive_c"));
    if let Ok(pf) = std::env::var("ProgramFiles") {
        roots.push(PathBuf::from(pf));
    }
    if let Ok(pf) = std::env::var("ProgramFiles(x86)") {
        roots.push(PathBuf::from(pf));
    }
    #[cfg(windows)]
    {
        roots.push(PathBuf::from(r"C:\Program Files"));
        roots.push(PathBuf::from(r"C:\Program Files (x86)"));
        roots.push(PathBuf::from(r"C:\Tally.ERP9"));
        roots.push(PathBuf::from(r"C:\TallyPrime"));
        for from_reg in registry_tally_exes() {
            if let Some(parent) = from_reg.parent() {
                roots.push(parent.to_path_buf());
            }
        }
    }
    roots
}

fn collect_tally_exes(dir: &Path, out: &mut Vec<PathBuf>, depth: u8) {
    if depth > 3 || !dir.is_dir() {
        return;
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if path.is_file() && name == "tally.exe" {
            out.push(path);
            continue;
        }
        if path.is_dir() && (depth == 0 || name.contains("tally")) {
            collect_tally_exes(&path, out, depth + 1);
        }
    }
}

#[cfg(windows)]
fn registry_tally_exes() -> Vec<PathBuf> {
    let keys = [
        r"HKCU\Software\Tally Solutions",
        r"HKLM\SOFTWARE\Tally Solutions",
        r"HKLM\SOFTWARE\WOW6432Node\Tally Solutions",
    ];
    let mut found = Vec::new();
    for key in keys {
        let output = Command::new("reg")
            .args(["query", key, "/s"])
            .output();
        let Ok(output) = output else { continue };
        let text = String::from_utf8_lossy(&output.stdout);
        for token in text.split_whitespace() {
            let path = token.trim_matches('"');
            if path.to_lowercase().ends_with("tally.exe") {
                let buf = PathBuf::from(path);
                if buf.is_file() {
                    found.push(buf);
                }
            }
        }
    }
    found
}

pub fn tally_process_running() -> bool {
    #[cfg(windows)]
    {
        let output = Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq tally.exe", "/NH"])
            .output();
        return output
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).to_lowercase().contains("tally.exe"))
            .unwrap_or(false);
    }
    #[cfg(not(windows))]
    {
        Command::new("pgrep")
            .args(["-f", "[t]ally.exe"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
}

fn stop_tally_processes() -> Result<(), String> {
    signal_tally(false);
    Ok(())
}

fn force_stop_tally() {
    signal_tally(true);
}

fn signal_tally(force: bool) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        if force {
            cmd.args(["/F", "/IM", "tally.exe"]);
        } else {
            cmd.args(["/IM", "tally.exe"]);
        }
        let _ = cmd.output();
    }
    #[cfg(not(windows))]
    {
        let sig = if force { "-KILL" } else { "-TERM" };
        let _ = Command::new("pkill")
            .args([sig, "-f", "[t]ally.exe"])
            .output();
    }
}

fn spawn_minimized(exe: &Path) -> Result<(), String> {
    let dir = exe.parent().ok_or("Tally path has no folder.")?;
    #[cfg(windows)]
    {
        let script = format!(
            "Start-Process -FilePath '{}' -WorkingDirectory '{}' -WindowStyle Minimized",
            exe.display().to_string().replace('\'', "''"),
            dir.display().to_string().replace('\'', "''"),
        );
        Command::new("powershell")
            .args(["-NoProfile", "-Command", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("Couldn't start Tally: {e}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        if Command::new("wine").arg("--version").output().is_err() {
            return Err(
                "Wine isn't available, so NELA can't start Tally. Open TallyPrime, load the company, then connect."
                    .into(),
            );
        }
        let mut cmd = Command::new("wine");
        cmd.arg(exe).current_dir(dir);
        if let Some(prefix) = wine_prefix_for(exe) {
            cmd.env("WINEPREFIX", prefix);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        cmd.spawn()
            .map_err(|e| format!("Couldn't start Tally: {e}"))?;
        minimize_tally_window();
        Ok(())
    }
}

fn wine_prefix_for(exe: &Path) -> Option<PathBuf> {
    let mut cur = exe.parent();
    while let Some(dir) = cur {
        if dir.file_name().and_then(|n| n.to_str()) == Some("drive_c") {
            return dir.parent().map(|p| p.to_path_buf());
        }
        cur = dir.parent();
    }
    None
}

fn raise_tally_window() {
    show_tally_window(true);
}

fn minimize_tally_window() {
    show_tally_window(false);
}

fn show_tally_window(raise: bool) {
    #[cfg(windows)]
    {
        let script = if raise {
            r#"
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class NelaTallyWin {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
}
"@
$p = Get-Process tally -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) {
  [NelaTallyWin]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
  [NelaTallyWin]::SetForegroundWindow($p.MainWindowHandle) | Out-Null
}
"#
        } else {
            ""
        };
        if !script.is_empty() {
            let _ = Command::new("powershell")
                .args(["-NoProfile", "-Command", script])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
        }
    }
    #[cfg(not(windows))]
    {
        if let Some(id) = wmctrl_tally_id() {
            if raise {
                let _ = Command::new("wmctrl")
                    .args(["-i", "-r", &id, "-b", "remove,minimized"])
                    .output();
                let _ = Command::new("wmctrl").args(["-i", "-a", &id]).output();
            } else {
                let _ = Command::new("wmctrl")
                    .args(["-i", "-r", &id, "-b", "add,minimized"])
                    .output();
            }
            return;
        }
        let action = if raise { "windowactivate" } else { "windowminimize" };
        let _ = Command::new("xdotool")
            .args(["search", "--name", "Tally", action])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .output();
    }
}

#[cfg(not(windows))]
fn wmctrl_tally_id() -> Option<String> {
    let output = Command::new("wmctrl").args(["-l"]).output().ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    for line in text.lines() {
        if line.to_lowercase().contains("tally") {
            return line.split_whitespace().next().map(|s| s.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "\
;;TallyPrime workstation specific parameters file
[TALLY]
Tally Gateway Server=localhost:9999
Default Companies=Yes
Load=100000
Data=C:\\users\\Public\\TallyPrimeEditLog\\data
Client Server=None
";

    #[test]
    fn patch_rewrites_only_client_server_and_appends_port() {
        let patched = patch_tally_ini(SAMPLE, 9000);
        assert!(patched.changed);
        assert!(patched.text.contains("Load=100000"));
        assert!(patched.text.contains("Data=C:\\users\\Public\\TallyPrimeEditLog\\data"));
        assert!(patched.text.contains("Tally Gateway Server=localhost:9999"));
        assert!(patched.text.contains("Client Server=Both"));
        assert!(!patched.text.contains("Client Server=None"));
        assert!(patched.text.contains("ServerPort=9000"));
        assert_eq!(ini_server_port(&patched.text), Some(9000));
    }

    #[test]
    fn patch_leaves_a_serving_ini_unchanged() {
        let raw = "Client Server=Both\nServerPort=9000\nLoad=100000\n";
        let patched = patch_tally_ini(raw, 9000);
        assert!(!patched.changed);
        assert_eq!(patched.text, raw);
    }

    #[test]
    fn patch_accepts_clientserver_without_a_space() {
        let raw = "ClientServer=Server\nServerPort=9001\n";
        let patched = patch_tally_ini(raw, 9000);
        assert!(!patched.changed);
        assert!(patched.text.contains("ClientServer=Server"));
        assert!(patched.text.contains("ServerPort=9001"));
        assert_eq!(ini_server_port(&patched.text), Some(9001));
    }

    #[test]
    fn patch_appends_when_keys_are_missing() {
        let raw = "Load=100000\nData=D:\\Tally\\Data\n";
        let patched = patch_tally_ini(raw, 9000);
        assert!(patched.changed);
        assert!(patched.text.starts_with("Load=100000\nData=D:\\Tally\\Data\n"));
        assert!(patched.text.contains("Client Server=Both\n"));
        assert!(patched.text.contains("ServerPort=9000\n"));
    }

    }
