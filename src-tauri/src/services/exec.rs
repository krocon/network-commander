//! Runs a helper program of the system (`route`, `ifconfig`, `networksetup`) and returns its output.
//!
//! No shell, ever: an absolute program path and a list of arguments, `LC_ALL=C` for output that
//! does not depend on the language. The child dies with its future (`kill_on_drop`), so a stopped
//! scan leaves nothing behind.

use crate::error::{AppError, AppResult, ErrorCode};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;

/// More output than any of the helpers prints for a home or office network.
const MAX_OUTPUT: u64 = 4 * 1024 * 1024;

/// The first of `candidates` that exists.
pub fn find_program(candidates: &[&str]) -> Option<PathBuf> {
    candidates
        .iter()
        .map(PathBuf::from)
        .find(|p| p.is_absolute() && p.is_file())
}

/// Runs `program` with `args` and returns its standard output (lossy UTF-8). Fails when it cannot
/// start, does not end within `limit` or ends with an error code.
pub async fn run(program: &Path, args: &[&str], limit: Duration) -> AppResult<String> {
    if !program.is_absolute() {
        return Err(AppError::invalid("only absolute program paths are run").with_path(program));
    }
    let mut child = tokio::process::Command::new(program)
        .args(args)
        .env("LC_ALL", "C")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| AppError::from_io(&e, program))?;
    let Some(stdout) = child.stdout.take() else {
        return Err(AppError::new(ErrorCode::Io, "no output pipe").with_path(program));
    };
    let work = async {
        let mut bytes = Vec::new();
        stdout
            .take(MAX_OUTPUT)
            .read_to_end(&mut bytes)
            .await
            .map_err(|e| AppError::from_io(&e, program))?;
        let status = child
            .wait()
            .await
            .map_err(|e| AppError::from_io(&e, program))?;
        Ok::<_, AppError>((bytes, status))
    };
    let (bytes, status) = tokio::time::timeout(limit, work).await.map_err(|_| {
        AppError::new(ErrorCode::Io, "the program did not answer in time").with_path(program)
    })??;
    if !status.success() {
        return Err(AppError::new(ErrorCode::Io, format!("ended with {status}")).with_path(program));
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn runs_a_program_and_reads_its_output() {
        let echo = find_program(&["/bin/echo", "/usr/bin/echo"]).unwrap();
        let out = run(&echo, &["a", "b"], Duration::from_secs(5))
            .await
            .unwrap();
        assert_eq!(out.trim(), "a b");
    }

    #[tokio::test]
    async fn refuses_relative_paths_and_reports_failures() {
        let relative = run(Path::new("echo"), &[], Duration::from_secs(1)).await;
        assert_eq!(relative.unwrap_err().code, ErrorCode::InvalidInput);
        let fail = find_program(&["/usr/bin/false", "/bin/false"]).unwrap();
        assert!(run(&fail, &[], Duration::from_secs(5)).await.is_err());
        let sleep = find_program(&["/bin/sleep", "/usr/bin/sleep"]).unwrap();
        let slow = run(&sleep, &["5"], Duration::from_millis(100)).await;
        assert!(slow.unwrap_err().message.contains("in time"));
    }
}
