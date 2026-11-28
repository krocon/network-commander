//! The settings of the frontend: one JSON object in `<app-data>/settings.json`.
//!
//! Written whole through `<file>.part` and `rename`, so a crash never leaves half a file. What
//! cannot be read counts as "nothing saved yet": the frontend then starts with its defaults.

use crate::error::{AppError, AppResult};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// More than the frontend ever stores (names and comments of a few thousand devices).
pub const MAX_SETTINGS_BYTES: usize = 1024 * 1024;

pub struct SettingsStore {
    path: PathBuf,
    /// One write at a time: two `rename`s of the same `.part` must not cross.
    lock: Mutex<()>,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The stored object; `None` when there is none or it is not a JSON object.
    pub fn load(&self) -> Option<Value> {
        let text = std::fs::read_to_string(&self.path).ok()?;
        serde_json::from_str::<Value>(&text)
            .ok()
            .filter(Value::is_object)
    }

    pub fn save(&self, settings: &Value) -> AppResult<()> {
        if !settings.is_object() {
            return Err(AppError::invalid("settings must be an object"));
        }
        let text =
            serde_json::to_string_pretty(settings).map_err(|e| AppError::invalid(e.to_string()))?;
        if text.len() > MAX_SETTINGS_BYTES {
            return Err(AppError::invalid("the settings are too large"));
        }
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let part = self.path.with_extension("json.part");
        std::fs::write(&part, text).map_err(|e| AppError::from_io(&e, &part))?;
        std::fs::rename(&part, &self.path).map_err(|e| AppError::from_io(&e, &self.path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn saves_and_loads_an_object() {
        let dir = tempfile::tempdir().unwrap();
        let store = SettingsStore::new(dir.path().join("settings.json"));
        assert_eq!(store.load(), None);
        store.save(&json!({ "a": 1 })).unwrap();
        assert_eq!(store.load(), Some(json!({ "a": 1 })));
        assert!(!dir.path().join("settings.json.part").exists());
    }

    #[test]
    fn refuses_what_is_no_object_and_ignores_broken_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let store = SettingsStore::new(path.clone());
        assert!(store.save(&json!([1, 2])).is_err());
        std::fs::write(&path, "{ broken").unwrap();
        assert_eq!(store.load(), None);
        std::fs::write(&path, "[1]").unwrap();
        assert_eq!(store.load(), None);
        let big = "x".repeat(MAX_SETTINGS_BYTES);
        assert!(store.save(&json!({ "big": big })).is_err());
    }
}
