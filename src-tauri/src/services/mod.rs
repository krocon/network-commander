//! Application services. Nothing in here knows Tauri: what has to reach the frontend goes through
//! [`Notifier`], which `lib.rs` implements with Tauri events and tests with a recorder.

pub mod capture_store;
pub mod dashboard_service;
pub mod event_log;
pub mod export_service;
pub mod iperf_analytics;
pub mod iperf_parser;
pub mod iperf_scheduler;
pub mod iperf_service;
pub mod iperf_store;
pub mod neighbors;
pub mod nmap_diff;
pub mod nmap_profiles;
pub mod nmap_scripts;
pub mod nmap_service;
pub mod nmap_xml;
pub mod nse;
pub mod process_manager;
pub mod project_service;
pub mod reports_service;
pub mod scan_store;
pub mod search_service;
pub mod secrets;
pub mod storage_service;
pub mod tool_installer;
pub mod tool_service;
pub mod topology_service;
pub mod tshark_parse;
pub mod tshark_service;
pub mod zabbix_client;
pub mod zabbix_service;

use crate::models::{AppEvent, ProcessInfo, ProcessOutput};

/// Where state changes go that the frontend shows live.
pub trait Notifier: Send + Sync + 'static {
    /// A process started or ended.
    fn process_state(&self, info: &ProcessInfo);
    /// New output lines of a process, already batched.
    fn process_output(&self, output: &ProcessOutput);
    /// A new entry of the activity feed.
    fn app_event(&self, event: &AppEvent);
    /// A state change of a module (`scanner://updated` …) with its payload.
    fn module_event(&self, name: &'static str, payload: serde_json::Value);
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use std::sync::Mutex;

    /// Records everything it is told.
    #[derive(Default)]
    pub struct Recorder {
        pub states: Mutex<Vec<ProcessInfo>>,
        pub outputs: Mutex<Vec<ProcessOutput>>,
        pub events: Mutex<Vec<AppEvent>>,
        pub module_events: Mutex<Vec<(&'static str, serde_json::Value)>>,
    }

    impl Notifier for Recorder {
        fn process_state(&self, info: &ProcessInfo) {
            self.states.lock().unwrap().push(info.clone());
        }
        fn process_output(&self, output: &ProcessOutput) {
            self.outputs.lock().unwrap().push(output.clone());
        }
        fn app_event(&self, event: &AppEvent) {
            self.events.lock().unwrap().push(event.clone());
        }
        fn module_event(&self, name: &'static str, payload: serde_json::Value) {
            self.module_events.lock().unwrap().push((name, payload));
        }
    }
}
