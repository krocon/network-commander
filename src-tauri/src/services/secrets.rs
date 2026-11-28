//! Secrets (Zabbix tokens and passwords) only in the OS keychain: macOS Keychain, Windows
//! Credential Manager, Secret Service on Linux. Never in SQLite, settings, logs or error texts.
//! Without a working keychain, saving fails with a clear error; there is no plain-text fallback.

use crate::error::{AppError, AppResult, ErrorCode};
use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;

/// The service name of the app's entries in the keychain.
pub const SERVICE: &str = "io.github.krocon.networkcommander";

/// A secret value: its `Debug` and `Display` never show it.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// The value, for the one place that sends it.
    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

impl Drop for Secret {
    /// Overwrites the bytes with zeros (same allocation) before the memory is freed.
    fn drop(&mut self) {
        let len = self.0.len();
        self.0.clear();
        self.0.extend(std::iter::repeat_n('\0', len));
        self.0.clear();
    }
}

pub trait SecretStore: Send + Sync + 'static {
    fn set(&self, key: &str, value: &Secret) -> AppResult<()>;
    fn get(&self, key: &str) -> AppResult<Option<Secret>>;
    fn delete(&self, key: &str) -> AppResult<()>;
}

fn keychain_error(e: impl fmt::Display) -> AppError {
    // keyring errors name the entry, never the secret
    AppError::new(ErrorCode::KeychainError, e.to_string())
}

/// The OS keychain.
#[derive(Default)]
pub struct KeyringSecretStore;

impl SecretStore for KeyringSecretStore {
    fn set(&self, key: &str, value: &Secret) -> AppResult<()> {
        keyring::Entry::new(SERVICE, key)
            .and_then(|e| e.set_password(value.expose()))
            .map_err(keychain_error)
    }

    fn get(&self, key: &str) -> AppResult<Option<Secret>> {
        let entry = keyring::Entry::new(SERVICE, key).map_err(keychain_error)?;
        match entry.get_password() {
            Ok(v) => Ok(Some(Secret::new(v))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keychain_error(e)),
        }
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        let entry = keyring::Entry::new(SERVICE, key).map_err(keychain_error)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keychain_error(e)),
        }
    }
}

/// Secrets in memory (tests).
#[derive(Default)]
pub struct MemorySecretStore {
    values: Mutex<HashMap<String, Secret>>,
}

impl MemorySecretStore {
    pub fn keys(&self) -> Vec<String> {
        self.values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .keys()
            .cloned()
            .collect()
    }
}

impl SecretStore for MemorySecretStore {
    fn set(&self, key: &str, value: &Secret) -> AppResult<()> {
        self.values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(key.to_owned(), value.clone());
        Ok(())
    }

    fn get(&self, key: &str) -> AppResult<Option<Secret>> {
        Ok(self
            .values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(key)
            .cloned())
    }

    fn delete(&self, key: &str) -> AppResult<()> {
        self.values
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(key);
        Ok(())
    }
}

/// The keychain key of a Zabbix server.
pub fn zabbix_key(server_id: i64) -> String {
    format!("zabbix-server-{server_id}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_secret_never_shows_itself() {
        let s = Secret::new("super-geheim-123");
        assert_eq!(format!("{s:?}"), "Secret(***)");
        assert_eq!(format!("{s}"), "***");
        assert_eq!(s.expose(), "super-geheim-123");
        #[derive(Debug)]
        #[allow(dead_code)]
        struct Holder {
            token: Secret,
        }
        assert!(!format!("{:?}", Holder { token: s }).contains("geheim"));
    }

    #[test]
    fn the_memory_store_sets_gets_and_deletes() {
        let store = MemorySecretStore::default();
        store.set(&zabbix_key(1), &Secret::new("t")).unwrap();
        assert_eq!(store.get("zabbix-server-1").unwrap().unwrap().expose(), "t");
        store.delete("zabbix-server-1").unwrap();
        assert!(store.get("zabbix-server-1").unwrap().is_none());
        store.delete("zabbix-server-1").unwrap();
    }
}
