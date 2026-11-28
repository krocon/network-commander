//! Tool detection: where TShark, Wireshark, Nmap and iPerf3 are installed and which version.
//!
//! A tool is looked for in the configured path, else in `PATH` and the usual install folders of
//! the platform (an app started from the Finder or the Start menu has a short `PATH`). Its version
//! comes from running it with `--version` through the process manager. Nothing is installed or
//! downloaded here (that is `tool_installer`, on an explicit request only).

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{now_ms, NewEvent, Severity, ToolId, ToolStatus};
use crate::services::event_log::EventLog;
use crate::services::process_manager::{ProcessManager, ProcessSpec};
use crate::services::storage_service::Storage;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const VERSION_LIMIT: Duration = Duration::from_secs(10);

enum Probe {
    /// Run the tool with these arguments and read the version from what it prints.
    Version(&'static [&'static str]),
    /// A GUI program that is not started for a version: it has the version of the command line
    /// tool installed next to it.
    SameAs(ToolId),
}

pub struct ToolDef {
    pub id: ToolId,
    pub name: &'static str,
    /// File names (without `.exe`) the executable may have, also for a configured path.
    pub executables: &'static [&'static str],
    probe: Probe,
}

const TOOLS: &[ToolDef] = &[
    ToolDef {
        id: ToolId::Tshark,
        name: "TShark",
        executables: &["tshark"],
        probe: Probe::Version(&["--version"]),
    },
    ToolDef {
        id: ToolId::Wireshark,
        name: "Wireshark",
        executables: &["wireshark"],
        probe: Probe::SameAs(ToolId::Tshark),
    },
    ToolDef {
        id: ToolId::Nmap,
        name: "Nmap",
        executables: &["nmap"],
        probe: Probe::Version(&["--version"]),
    },
    ToolDef {
        id: ToolId::Iperf3,
        name: "iPerf3",
        executables: &["iperf3"],
        probe: Probe::Version(&["--version"]),
    },
];

pub fn tool_def(id: ToolId) -> &'static ToolDef {
    // every id has an entry (test)
    TOOLS.iter().find(|t| t.id == id).unwrap_or(&TOOLS[0])
}

/// Folders tools are usually installed in, besides `PATH`.
fn usual_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        for d in [
            "/opt/homebrew/bin",
            "/opt/homebrew/sbin",
            "/usr/local/bin",
            "/usr/local/sbin",
            "/opt/local/bin",
            "/Applications/Wireshark.app/Contents/MacOS",
        ] {
            dirs.push(PathBuf::from(d));
        }
    } else if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(base) = std::env::var_os(var) {
                for sub in ["Wireshark", "Nmap", "iperf3"] {
                    dirs.push(Path::new(&base).join(sub));
                }
            }
        }
        // winget links portable packages (iPerf3) here; the new `PATH` only reaches new processes
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(
                Path::new(&local)
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links"),
            );
        }
    } else {
        for d in [
            "/usr/local/bin",
            "/usr/local/sbin",
            "/usr/bin",
            "/usr/sbin",
            "/bin",
            "/snap/bin",
        ] {
            dirs.push(PathBuf::from(d));
        }
    }
    dirs
}

/// `PATH` first, then the usual folders, each once and only absolute ones.
pub fn search_dirs(path_env: Option<&OsStr>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let from_env = path_env
        .map(|p| std::env::split_paths(p).collect::<Vec<_>>())
        .unwrap_or_default();
    for dir in from_env.into_iter().chain(usual_dirs()) {
        if dir.is_absolute() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    }
    dirs
}

fn file_name(executable: &str) -> String {
    if cfg!(windows) {
        format!("{executable}.exe")
    } else {
        executable.to_owned()
    }
}

#[cfg(unix)]
pub fn is_executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    path.metadata()
        .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
pub fn is_executable(path: &Path) -> bool {
    path.is_file()
}

/// The first executable of the tool in `dirs`.
pub fn find_executable(def: &ToolDef, dirs: &[PathBuf]) -> Option<PathBuf> {
    dirs.iter()
        .flat_map(|dir| {
            def.executables
                .iter()
                .map(move |name| dir.join(file_name(name)))
        })
        .find(|candidate| is_executable(candidate))
}

/// A path the user configured: absolute, an executable file, and named like the tool, so the
/// setting cannot be used to run some other program.
pub fn check_custom_path(def: &ToolDef, raw: &str) -> AppResult<PathBuf> {
    let path = PathBuf::from(raw.trim());
    if raw.len() > 4096 || !path.is_absolute() {
        return Err(AppError::invalid("an absolute path is needed").with_path(&path));
    }
    let stem = path
        .file_stem()
        .and_then(OsStr::to_str)
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !def.executables.contains(&stem.as_str()) {
        return Err(AppError::invalid(format!(
            "the file must be named {}",
            def.executables
                .iter()
                .map(|e| file_name(e))
                .collect::<Vec<_>>()
                .join(" or ")
        ))
        .with_path(&path));
    }
    if !path.exists() {
        return Err(AppError::new(ErrorCode::NotFound, "file not found").with_path(&path));
    }
    if !is_executable(&path) {
        return Err(
            AppError::new(ErrorCode::PermissionDenied, "not an executable file").with_path(&path),
        );
    }
    Ok(path)
}

/// The first version number (`7.98`, `4.4.2`, `3.17.1`) in what a tool prints.
pub fn parse_version(output: &str) -> Option<String> {
    let is_part = |c: char| c.is_ascii_digit() || c == '.';
    for line in output.lines().take(5) {
        for word in line.split(|c: char| !(is_part(c))) {
            let word = word.trim_matches('.');
            let parts: Vec<&str> = word.split('.').collect();
            if (2..=4).contains(&parts.len()) && parts.iter().all(|p| !p.is_empty() && p.len() <= 6)
            {
                return Some(word.to_owned());
            }
        }
    }
    None
}

#[derive(Clone)]
pub struct ToolService {
    storage: Arc<Storage>,
    processes: ProcessManager,
    events: EventLog,
}

impl ToolService {
    pub fn new(storage: Arc<Storage>, processes: ProcessManager, events: EventLog) -> Self {
        Self {
            storage,
            processes,
            events,
        }
    }

    pub async fn detect_all(&self) -> AppResult<Vec<ToolStatus>> {
        self.detect_all_in(&search_dirs(std::env::var_os("PATH").as_deref()))
            .await
    }

    /// All tools, looked for in `dirs` (configured paths still win).
    pub async fn detect_all_in(&self, dirs: &[PathBuf]) -> AppResult<Vec<ToolStatus>> {
        let mut out = Vec::with_capacity(ToolId::ALL.len());
        for id in ToolId::ALL {
            out.push(self.detect_in(id, dirs).await?);
        }
        Ok(out)
    }

    pub async fn detect(&self, id: ToolId) -> AppResult<ToolStatus> {
        self.detect_in(id, &search_dirs(std::env::var_os("PATH").as_deref()))
            .await
    }

    /// Sets (after checking it) or clears the configured path of a tool.
    pub fn set_custom_path(&self, id: ToolId, path: Option<&str>) -> AppResult<()> {
        match path.map(str::trim).filter(|p| !p.is_empty()) {
            Some(raw) => {
                let checked = check_custom_path(tool_def(id), raw)?;
                self.storage
                    .set_tool_path(id, Some(&checked.display().to_string()))
            }
            None => self.storage.set_tool_path(id, None),
        }
    }

    pub async fn detect_in(&self, id: ToolId, dirs: &[PathBuf]) -> AppResult<ToolStatus> {
        let def = tool_def(id);
        let record = self.storage.tool_record(id)?;
        let mut status = ToolStatus {
            id,
            name: def.name.to_owned(),
            available: false,
            executable_path: None,
            custom_path: record.custom_path.clone(),
            version: None,
            error: None,
            checked_at: now_ms(),
        };
        let executable = match &record.custom_path {
            Some(custom) => match check_custom_path(def, custom) {
                Ok(path) => Some(path),
                Err(e) => {
                    status.error = Some(e.message);
                    None
                }
            },
            None => find_executable(def, dirs),
        };
        if let Some(path) = executable {
            status.executable_path = Some(path.display().to_string());
            match self.version_of(def, &path).await {
                Ok(version) => {
                    status.available = true;
                    status.version = version;
                }
                Err(e) => status.error = Some(e.message),
            }
        }
        self.remember(
            &status,
            record.last_available,
            record.last_version.as_deref(),
        )?;
        Ok(status)
    }

    async fn version_of(&self, def: &ToolDef, path: &Path) -> AppResult<Option<String>> {
        let (program, args, name) = match def.probe {
            Probe::Version(args) => (path.to_path_buf(), args, def.name),
            Probe::SameAs(other) => {
                let other = tool_def(other);
                let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
                let Some(sibling) = find_executable(other, &[dir]) else {
                    // the program is there, its version just stays unknown
                    return Ok(None);
                };
                let Probe::Version(args) = other.probe else {
                    return Ok(None);
                };
                (sibling, args, other.name)
            }
        };
        let spec = ProcessSpec {
            tool: def.id.as_str().to_owned(),
            label: format!("{name}: Version ermitteln"),
            program,
            args: args.iter().map(|a| (*a).to_owned()).collect(),
            ..Default::default()
        };
        let captured = self.processes.run_capture(spec, VERSION_LIMIT).await?;
        let version = parse_version(&captured.stdout).or_else(|| parse_version(&captured.stderr));
        if version.is_none() && captured.info.exit_code != Some(0) {
            return Err(AppError::new(
                ErrorCode::ProcessFailed,
                format!(
                    "{name} --version ended with code {:?}",
                    captured.info.exit_code
                ),
            ));
        }
        Ok(version)
    }

    /// Stores the result and records an event when it differs from the last one.
    fn remember(
        &self,
        status: &ToolStatus,
        before: Option<bool>,
        version_before: Option<&str>,
    ) -> AppResult<()> {
        self.storage
            .set_tool_result(status.id, status.available, status.version.as_deref())?;
        let source = status.id.as_str().to_owned();
        let version = status.version.clone().unwrap_or_default();
        let event = match (before, status.available) {
            (None | Some(false), true) => Some(NewEvent {
                kind: "tool_detected",
                severity: Severity::Success,
                title: format!("{} {} erkannt", status.name, version).replace("  ", " "),
                detail: status.executable_path.clone(),
                source,
            }),
            (Some(true), false) => Some(NewEvent {
                kind: "tool_lost",
                severity: Severity::Warning,
                title: format!("{} ist nicht mehr verfügbar", status.name),
                detail: status.error.clone(),
                source,
            }),
            (Some(true), true) if version_before != status.version.as_deref() => Some(NewEvent {
                kind: "tool_version_changed",
                severity: Severity::Info,
                title: format!("{}: Version {}", status.name, version),
                detail: version_before.map(|v| format!("vorher {v}")),
                source,
            }),
            _ => None,
        };
        if let Some(event) = event {
            self.events.record(event)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_has_a_definition() {
        for id in ToolId::ALL {
            assert_eq!(tool_def(id).id, id);
        }
    }

    #[test]
    fn reads_the_version_of_each_tool() {
        assert_eq!(
            parse_version("Nmap version 7.98 ( https://nmap.org )").as_deref(),
            Some("7.98")
        );
        assert_eq!(
            parse_version(
                "TShark (Wireshark) 4.4.2 (v4.4.2-0-g9947b17309f5).\n\nCopyright 1998-2024"
            )
            .as_deref(),
            Some("4.4.2")
        );
        assert_eq!(
            parse_version("iperf 3.17.1 (cJSON 1.7.15)\nDarwin host 24.0.0").as_deref(),
            Some("3.17.1")
        );
        assert_eq!(parse_version("no numbers here 7"), None);
        assert_eq!(parse_version(""), None);
    }

    #[test]
    fn search_dirs_are_absolute_and_unique() {
        let (a, b) = if cfg!(windows) {
            (PathBuf::from(r"C:\a\bin"), PathBuf::from(r"C:\b"))
        } else {
            (PathBuf::from("/a/bin"), PathBuf::from("/b"))
        };
        let joined =
            std::env::join_paths([a.as_path(), Path::new("relative"), a.as_path(), b.as_path()])
                .unwrap();
        let dirs = search_dirs(Some(&joined));
        assert_eq!(&dirs[..2], [a, b]);
        assert!(dirs.iter().all(|d| d.is_absolute()));
        let unique: std::collections::HashSet<_> = dirs.iter().collect();
        assert_eq!(unique.len(), dirs.len());
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use crate::services::testing::Recorder;
        use std::os::unix::fs::PermissionsExt;

        fn script(dir: &Path, name: &str, body: &str) -> PathBuf {
            let path = dir.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path
        }

        fn service() -> (ToolService, Arc<Recorder>, Arc<Storage>) {
            let recorder = Arc::new(Recorder::default());
            let storage = Arc::new(Storage::open_in_memory().unwrap());
            let processes = ProcessManager::new(recorder.clone());
            let events = EventLog::new(storage.clone(), recorder.clone());
            (
                ToolService::new(storage.clone(), processes, events),
                recorder,
                storage,
            )
        }

        #[test]
        fn a_custom_path_must_be_the_tool_itself() {
            let dir = tempfile::tempdir().unwrap();
            let nmap = script(dir.path(), "nmap", "true");
            let other = script(dir.path(), "evil", "true");
            let plain = dir.path().join("iperf3");
            std::fs::write(&plain, "x").unwrap();
            let def = tool_def(ToolId::Nmap);
            assert_eq!(
                check_custom_path(def, nmap.to_str().unwrap()).unwrap(),
                nmap
            );
            assert_eq!(
                check_custom_path(def, "nmap").unwrap_err().code,
                ErrorCode::InvalidInput
            );
            assert_eq!(
                check_custom_path(def, other.to_str().unwrap())
                    .unwrap_err()
                    .code,
                ErrorCode::InvalidInput
            );
            assert_eq!(
                check_custom_path(def, dir.path().join("x/nmap").to_str().unwrap())
                    .unwrap_err()
                    .code,
                ErrorCode::NotFound
            );
            assert_eq!(
                check_custom_path(tool_def(ToolId::Iperf3), plain.to_str().unwrap())
                    .unwrap_err()
                    .code,
                ErrorCode::PermissionDenied
            );
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn detects_a_tool_its_version_and_tells_once() {
            let dir = tempfile::tempdir().unwrap();
            let nmap = script(
                dir.path(),
                "nmap",
                "echo 'Nmap version 7.98 ( https://nmap.org )'",
            );
            let (service, recorder, _) = service();
            let dirs = vec![dir.path().to_path_buf()];

            let status = service.detect_in(ToolId::Nmap, &dirs).await.unwrap();
            assert!(status.available);
            assert_eq!(status.version.as_deref(), Some("7.98"));
            assert_eq!(status.executable_path.as_deref(), nmap.to_str());
            assert_eq!(status.custom_path, None);

            // the same result again is no news
            service.detect_in(ToolId::Nmap, &dirs).await.unwrap();
            let titles: Vec<String> = recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .map(|e| e.title.clone())
                .collect();
            assert_eq!(titles, ["Nmap 7.98 erkannt"]);

            std::fs::remove_file(&nmap).unwrap();
            let gone = service.detect_in(ToolId::Nmap, &dirs).await.unwrap();
            assert!(!gone.available);
            assert_eq!(gone.executable_path, None);
            let kinds: Vec<String> = recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .map(|e| e.kind.clone())
                .collect();
            assert_eq!(kinds, ["tool_detected", "tool_lost"]);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_missing_tool_is_unavailable_without_news() {
            let dir = tempfile::tempdir().unwrap();
            let (service, recorder, _) = service();
            let status = service
                .detect_in(ToolId::Iperf3, &[dir.path().to_path_buf()])
                .await
                .unwrap();
            assert!(!status.available);
            assert_eq!(status.error, None);
            assert!(recorder.events.lock().unwrap().is_empty());
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_configured_path_wins_and_a_broken_one_is_reported() {
            let found = tempfile::tempdir().unwrap();
            let own = tempfile::tempdir().unwrap();
            script(found.path(), "iperf3", "echo 'iperf 3.1.0'");
            let custom = script(own.path(), "iperf3", "echo 'iperf 3.17.1 (cJSON 1.7.15)'");
            let (service, _, _) = service();
            let dirs = vec![found.path().to_path_buf()];

            service
                .set_custom_path(ToolId::Iperf3, custom.to_str())
                .unwrap();
            let status = service.detect_in(ToolId::Iperf3, &dirs).await.unwrap();
            assert_eq!(status.version.as_deref(), Some("3.17.1"));
            assert_eq!(status.custom_path.as_deref(), custom.to_str());

            std::fs::remove_file(&custom).unwrap();
            let broken = service.detect_in(ToolId::Iperf3, &dirs).await.unwrap();
            assert!(!broken.available);
            assert_eq!(broken.error.as_deref(), Some("file not found"));

            service.set_custom_path(ToolId::Iperf3, Some("  ")).unwrap();
            let auto = service.detect_in(ToolId::Iperf3, &dirs).await.unwrap();
            assert_eq!(auto.version.as_deref(), Some("3.1.0"));
            assert_eq!(auto.custom_path, None);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn wireshark_is_not_started_and_takes_the_version_of_tshark_next_to_it() {
            let dir = tempfile::tempdir().unwrap();
            let marker = dir.path().join("started");
            script(
                dir.path(),
                "wireshark",
                &format!("touch '{}'", marker.display()),
            );
            let (service, _, _) = service();
            let dirs = vec![dir.path().to_path_buf()];

            let alone = service.detect_in(ToolId::Wireshark, &dirs).await.unwrap();
            assert!(alone.available);
            assert_eq!(alone.version, None);

            script(
                dir.path(),
                "tshark",
                "echo 'TShark (Wireshark) 4.4.2 (v4.4.2-0-g99).'",
            );
            let both = service.detect_in(ToolId::Wireshark, &dirs).await.unwrap();
            assert_eq!(both.version.as_deref(), Some("4.4.2"));
            assert!(!marker.exists());
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_tool_that_fails_without_a_version_is_not_available() {
            let dir = tempfile::tempdir().unwrap();
            script(dir.path(), "nmap", "echo broken >&2; exit 2");
            let (service, _, _) = service();
            let status = service
                .detect_in(ToolId::Nmap, &[dir.path().to_path_buf()])
                .await
                .unwrap();
            assert!(!status.available);
            assert!(status.error.unwrap().contains("code Some(2)"));
        }
    }
}
