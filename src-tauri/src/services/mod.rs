//! Application services. Nothing in here knows Tauri: what has to reach the frontend goes through
//! [`Notifier`], which `lib.rs` implements with Tauri events and tests with a recorder.

pub mod event_log;
pub mod process_manager;
pub mod storage_service;
pub mod tool_service;

use crate::models::{AppEvent, ProcessInfo, ProcessOutput};

/// Where state changes go that the frontend shows live.
pub trait Notifier: Send + Sync + 'static {
    /// A process started or ended.
    fn process_state(&self, info: &ProcessInfo);
    /// New output lines of a process, already batched.
    fn process_output(&self, output: &ProcessOutput);
    /// A new entry of the activity feed.
    fn app_event(&self, event: &AppEvent);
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
    }
}
