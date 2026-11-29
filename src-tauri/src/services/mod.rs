//! Application services. Nothing in here knows Tauri: what has to reach the frontend goes through
//! [`Notifier`], which `lib.rs` implements with Tauri events and tests with a recorder.

pub mod exec;
pub mod lan;
pub mod neighbors;
pub mod route_dump;
pub mod settings_store;

/// Where state changes go that the frontend shows live.
pub trait Notifier: Send + Sync + 'static {
    /// An event (`lan://state` …) with its payload.
    fn emit(&self, name: &'static str, payload: serde_json::Value);
}

#[cfg(test)]
pub mod testing {
    use super::*;
    use std::sync::Mutex;

    /// Records everything it is told.
    #[derive(Default)]
    pub struct Recorder {
        pub events: Mutex<Vec<(&'static str, serde_json::Value)>>,
    }

    impl Notifier for Recorder {
        fn emit(&self, name: &'static str, payload: serde_json::Value) {
            self.events.lock().unwrap().push((name, payload));
        }
    }
}
