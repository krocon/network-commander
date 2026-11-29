//! Tauri commands: thin, one per request of the frontend. Together with `lib.rs` the only code
//! that knows Tauri. `src/app/core/api/` mirrors names and arguments.

pub mod files;
pub mod lan;
pub mod settings;
pub mod system;
