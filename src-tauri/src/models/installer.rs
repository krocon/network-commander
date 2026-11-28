//! DTOs of the tool installer (prompt 014). The frontend mirrors them from prompt 015 on.
//!
//! The frontend only ever sends tool ids and a confirmation; package names, flags and the
//! programs that run come from constants in `services/tool_installer.rs`.

use crate::models::{ToolId, ToolStatus};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PackageManagerId {
    Homebrew,
    Winget,
    Apt,
    Dnf,
    Pacman,
    Zypper,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageManagerInfo {
    pub id: PackageManagerId,
    pub name: String,
    pub executable_path: String,
    /// The program that asks for admin rights (`pkexec`), when one is used.
    pub elevation_tool: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallEligibility {
    /// The app runs the package manager; no admin rights needed.
    Direct,
    /// The app runs it; the OS asks for admin rights itself (Polkit, UAC).
    ElevatedPrompt,
    /// Needs a terminal (a password prompt on stdin) or a manual download: only shown.
    ManualTerminal,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallStep {
    pub tool: ToolId,
    pub tool_name: String,
    /// The package (unique per package manager); tools sharing one are installed once.
    pub package_id: String,
    /// For display and copying only. Never executed.
    pub display_command: String,
    pub eligibility: InstallEligibility,
    pub requires_admin: bool,
    pub already_installed: bool,
    /// Why the step is manual, or other things to know before.
    pub reason: Option<String>,
    /// What is left to do by hand afterwards (capture rights …).
    pub post_install_note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallPlan {
    /// `macos`, `windows`, `linux` (anything else gets only a fallback hint).
    pub os: String,
    pub manager: Option<PackageManagerInfo>,
    pub steps: Vec<ToolInstallStep>,
    /// One command (Windows: one line per package) for everything missing, to copy.
    pub combined_command: Option<String>,
    /// The commands of the `manual_terminal` steps only.
    pub manual_command: Option<String>,
    /// When there is no package manager to use.
    pub fallback_hint: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallRunState {
    Idle,
    Running,
    Completed,
    PartialFailure,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstallStepState {
    Pending,
    Running,
    Succeeded,
    Failed,
    Skipped,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallToolResult {
    pub tool: ToolId,
    pub package_id: String,
    pub state: InstallStepState,
    pub process_id: Option<u64>,
    pub exit_code: Option<i32>,
    pub message: Option<String>,
}

/// The state of the installer (event `tools://install`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallStatus {
    /// `0` until the first run.
    pub run_id: u64,
    pub state: InstallRunState,
    pub current_tool: Option<ToolId>,
    /// One per requested tool, in plan order.
    pub results: Vec<InstallToolResult>,
    pub started_at: Option<i64>,
    pub ended_at: Option<i64>,
    /// Cancelling was asked for, but the running step cannot be interrupted (it runs with admin
    /// rights); no further package starts.
    pub cancel_pending: bool,
    /// Tool detection after the run; empty before its end.
    pub tools: Vec<ToolStatus>,
}

impl InstallStatus {
    pub fn idle() -> Self {
        Self {
            run_id: 0,
            state: InstallRunState::Idle,
            current_tool: None,
            results: Vec::new(),
            started_at: None,
            ended_at: None,
            cancel_pending: false,
            tools: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialises_camel_case_fields_and_snake_case_enums() {
        let status = InstallStatus {
            results: vec![InstallToolResult {
                tool: ToolId::Iperf3,
                package_id: "iperf3".into(),
                state: InstallStepState::Succeeded,
                process_id: Some(3),
                exit_code: Some(0),
                message: None,
            }],
            state: InstallRunState::PartialFailure,
            ..InstallStatus::idle()
        };
        let json = serde_json::to_value(&status).unwrap();
        assert_eq!(json["state"], "partial_failure");
        assert_eq!(json["runId"], 0);
        assert_eq!(json["cancelPending"], false);
        assert_eq!(json["results"][0]["packageId"], "iperf3");
        assert_eq!(json["results"][0]["tool"], "iperf3");
        assert_eq!(
            serde_json::to_value(InstallEligibility::ElevatedPrompt).unwrap(),
            "elevated_prompt"
        );
        assert_eq!(
            serde_json::to_value(PackageManagerId::Homebrew).unwrap(),
            "homebrew"
        );
        let back: InstallStatus = serde_json::from_value(json).unwrap();
        assert_eq!(back, status);
    }
}
