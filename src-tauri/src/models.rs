//! DTOs shared with the frontend. `src/app/core/models/` mirrors them (camelCase on the wire).

pub mod capture;
pub mod installer;
pub mod iperf;
pub mod project;
pub mod reports;
pub mod scanner;
pub mod topology;
pub mod zabbix;

use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The external command line tools the app integrates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolId {
    Wireshark,
    Tshark,
    Nmap,
    Iperf3,
}

impl ToolId {
    pub const ALL: [ToolId; 4] = [
        ToolId::Tshark,
        ToolId::Wireshark,
        ToolId::Nmap,
        ToolId::Iperf3,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            ToolId::Wireshark => "wireshark",
            ToolId::Tshark => "tshark",
            ToolId::Nmap => "nmap",
            ToolId::Iperf3 => "iperf3",
        }
    }
}

/// What tool detection found for one tool.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub id: ToolId,
    pub name: String,
    pub available: bool,
    /// The executable that is used: the configured one or the one found.
    pub executable_path: Option<String>,
    /// The path the user configured; `None` = search automatically.
    pub custom_path: Option<String>,
    pub version: Option<String>,
    /// Why the tool is not available although something was found or configured.
    pub error: Option<String>,
    pub checked_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessState {
    Running,
    /// Ended by itself; `exit_code` says how.
    Exited,
    /// Ended because the app stopped it.
    Stopped,
    /// Ended without an exit code (killed by a signal) or could not be waited for.
    Failed,
}

/// How far a running process is, as far as its tool tells (Nmap `<taskprogress>`, iPerf3 intervals).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessProgress {
    /// 0–100; `None` when the tool reports only a stage.
    pub percent: Option<f32>,
    /// The current stage in the tool's words (`Connect Scan`, `Service scan` …).
    pub message: Option<String>,
    /// Estimated seconds left.
    pub eta_secs: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInfo {
    pub id: u64,
    /// The tool the process belongs to (`nmap`, `tshark` …).
    pub tool: String,
    /// What it does, for the user.
    pub label: String,
    /// Program and arguments for display. Never executed again from this text.
    pub command_line: String,
    pub pid: Option<u32>,
    pub state: ProcessState,
    pub exit_code: Option<i32>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub error: Option<String>,
    pub progress: Option<ProcessProgress>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum OutputStream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputLine {
    pub stream: OutputStream,
    pub text: String,
}

/// A batch of output lines of one process (event `process://output`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessOutput {
    pub id: u64,
    pub lines: Vec<OutputLine>,
}

/// The kept output of a process: the last lines, and how many older ones were dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputSnapshot {
    pub id: u64,
    pub lines: Vec<OutputLine>,
    pub dropped: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    Info,
    Success,
    Warning,
    Error,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Severity::Info => "info",
            Severity::Success => "success",
            Severity::Warning => "warning",
            Severity::Error => "error",
        }
    }

    pub fn parse(value: &str) -> Severity {
        match value {
            "success" => Severity::Success,
            "warning" => Severity::Warning,
            "error" => Severity::Error,
            _ => Severity::Info,
        }
    }
}

/// An entry of the activity feed and the notification centre, stored in SQLite.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEvent {
    pub id: i64,
    /// What happened, machine readable: `tool_detected`, `tool_lost` …
    pub kind: String,
    pub severity: Severity,
    pub title: String,
    pub detail: Option<String>,
    /// Where it comes from: a tool id or `system`.
    pub source: String,
    pub created_at: i64,
    pub read: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewEvent {
    pub kind: &'static str,
    pub severity: Severity,
    pub title: String,
    pub detail: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub data_dir: String,
    pub database_path: String,
}
