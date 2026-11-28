//! Tauri commands: thin, one per request of the frontend. Together with `lib.rs` the only code
//! that knows Tauri. `src/app/core/api/` mirrors names and arguments.

pub mod capture;
pub mod dashboard;
pub mod events;
pub mod files;
pub mod iperf;
pub mod monitoring;
pub mod processes;
pub mod reports;
pub mod scanner;
pub mod settings;
pub mod system;
pub mod tools;
pub mod topology;
