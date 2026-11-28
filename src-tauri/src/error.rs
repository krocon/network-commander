//! Structured, serialisable errors (`AppError { code, message, path }`), as in log-commander and
//! editlicious. `src/app/core/errors/app-error.ts` mirrors the codes.

use serde::Serialize;
use std::io;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    NotFound,
    PermissionDenied,
    Io,
    /// An argument of a command that cannot be used as given.
    InvalidInput,
    /// A tool id that is not in the catalog.
    UnknownTool,
    /// A process id the process manager does not (or no longer) know.
    UnknownProcess,
    /// A process could not be started, or did not answer in time.
    ProcessFailed,
    /// The local database could not be read or written.
    Storage,
    Unsupported,
    /// A server refused the credentials (Zabbix).
    AuthFailed,
    /// A server could not be reached, or answered with an HTTP error.
    NetworkError,
    /// The TLS connection failed (certificate, handshake).
    TlsError,
    /// The OS keychain could not store or read a secret.
    KeychainError,
    /// A server answered with an error of its own (Zabbix JSON-RPC).
    RemoteError,
    /// A report or export could not be produced (PDF, XML, font).
    ExportFailed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            path: None,
        }
    }

    pub fn with_path(mut self, path: &Path) -> Self {
        self.path = Some(path.display().to_string());
        self
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidInput, message)
    }

    pub fn from_io(error: &io::Error, path: &Path) -> Self {
        let code = match error.kind() {
            io::ErrorKind::NotFound => ErrorCode::NotFound,
            io::ErrorKind::PermissionDenied => ErrorCode::PermissionDenied,
            _ => ErrorCode::Io,
        };
        Self::new(code, error.to_string()).with_path(path)
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(ErrorCode::Storage, error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialises_code_message_and_path() {
        let error = AppError::new(ErrorCode::NotFound, "gone").with_path(Path::new("/x/nmap"));
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "code": "not_found", "message": "gone", "path": "/x/nmap" })
        );
        let plain = serde_json::to_value(AppError::invalid("bad")).unwrap();
        assert_eq!(
            plain,
            serde_json::json!({ "code": "invalid_input", "message": "bad" })
        );
    }

    #[test]
    fn maps_io_error_kinds() {
        let e = io::Error::new(io::ErrorKind::PermissionDenied, "no");
        assert_eq!(
            AppError::from_io(&e, Path::new("/a")).code,
            ErrorCode::PermissionDenied
        );
    }
}
