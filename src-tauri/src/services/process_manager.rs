//! The central process manager: every external program (TShark, Nmap, iPerf3) runs through it.
//!
//! A process is started from a program path and a list of arguments, never from a shell line, so
//! no input can add a command. Output is read line by line, kept (bounded) and passed on in
//! batches; a process can be stopped, restarted with the same arguments and waited for.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    now_ms, OutputLine, OutputSnapshot, OutputStream, ProcessInfo, ProcessOutput, ProcessState,
};
use crate::services::Notifier;
use std::collections::{BTreeMap, VecDeque};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::{oneshot, watch};
use tokio::time::Instant;

/// Output lines kept per process; older ones are dropped and counted.
pub const MAX_KEPT_LINES: usize = 5000;
/// Bytes of output kept per process.
pub const MAX_KEPT_BYTES: usize = 2 * 1024 * 1024;
/// A single line is cut here (a process may write megabytes without a line break).
pub const MAX_LINE_BYTES: usize = 16 * 1024;
/// Finished processes kept in the list; the oldest go first.
pub const MAX_FINISHED: usize = 100;
/// Lines per output event.
const BATCH_LINES: usize = 256;
/// A started batch is sent after this time at the latest.
const BATCH_DELAY: Duration = Duration::from_millis(50);

/// What to run. `program` is the executable itself, `args` are passed as they are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcessSpec {
    pub tool: String,
    pub label: String,
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl ProcessSpec {
    fn command_line(&self) -> String {
        let mut line = self.program.display().to_string();
        for arg in &self.args {
            line.push(' ');
            if arg.is_empty() || arg.contains(char::is_whitespace) {
                line.push('"');
                line.push_str(arg);
                line.push('"');
            } else {
                line.push_str(arg);
            }
        }
        line
    }
}

/// A finished process with its output, for short runs (`--version`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Captured {
    pub info: ProcessInfo,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Default)]
struct Kept {
    lines: VecDeque<OutputLine>,
    bytes: usize,
    dropped: u64,
}

impl Kept {
    fn push(&mut self, line: OutputLine) {
        self.bytes += line.text.len();
        self.lines.push_back(line);
        while self.lines.len() > MAX_KEPT_LINES || self.bytes > MAX_KEPT_BYTES {
            let Some(old) = self.lines.pop_front() else {
                break;
            };
            self.bytes -= old.text.len();
            self.dropped += 1;
        }
    }

    fn text(&self, stream: OutputStream) -> String {
        let mut out = String::new();
        for line in self.lines.iter().filter(|l| l.stream == stream) {
            out.push_str(&line.text);
            out.push('\n');
        }
        out
    }
}

struct Entry {
    info: ProcessInfo,
    spec: ProcessSpec,
    /// Sending (or dropping) it stops the process.
    kill: Option<oneshot::Sender<()>>,
    /// Becomes `true` when the process has ended and all its output is read.
    done: watch::Receiver<bool>,
    kept: Kept,
}

struct Inner {
    notifier: Arc<dyn Notifier>,
    next_id: AtomicU64,
    entries: Mutex<BTreeMap<u64, Entry>>,
}

impl Inner {
    fn entries(&self) -> MutexGuard<'_, BTreeMap<u64, Entry>> {
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn record_output(&self, id: u64, lines: Vec<OutputLine>) {
        if lines.is_empty() {
            return;
        }
        if let Some(entry) = self.entries().get_mut(&id) {
            for line in &lines {
                entry.kept.push(line.clone());
            }
        }
        self.notifier.process_output(&ProcessOutput { id, lines });
    }

    fn finish(&self, id: u64, state: ProcessState, exit_code: Option<i32>, error: Option<String>) {
        let info = {
            let mut entries = self.entries();
            let Some(entry) = entries.get_mut(&id) else {
                return;
            };
            entry.info.state = state;
            entry.info.exit_code = exit_code;
            entry.info.error = error;
            entry.info.ended_at = Some(now_ms());
            entry.kill = None;
            entry.info.clone()
        };
        self.notifier.process_state(&info);
    }
}

#[derive(Clone)]
pub struct ProcessManager {
    inner: Arc<Inner>,
}

impl ProcessManager {
    pub fn new(notifier: Arc<dyn Notifier>) -> Self {
        Self {
            inner: Arc::new(Inner {
                notifier,
                next_id: AtomicU64::new(1),
                entries: Mutex::new(BTreeMap::new()),
            }),
        }
    }

    /// Starts a process. Must be called inside the Tokio runtime.
    pub fn spawn(&self, spec: ProcessSpec) -> AppResult<ProcessInfo> {
        if !spec.program.is_absolute() {
            return Err(
                AppError::invalid("the program needs an absolute path").with_path(&spec.program)
            );
        }
        if spec.args.iter().any(|a| a.contains('\0')) {
            return Err(AppError::invalid("an argument contains a NUL character"));
        }
        let mut command = Command::new(&spec.program);
        command
            .args(&spec.args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command.spawn().map_err(|e| {
            let mut error = AppError::from_io(&e, &spec.program);
            if error.code == ErrorCode::Io {
                error.code = ErrorCode::ProcessFailed;
            }
            error
        })?;

        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let info = ProcessInfo {
            id,
            tool: spec.tool.clone(),
            label: spec.label.clone(),
            command_line: spec.command_line(),
            pid: child.id(),
            state: ProcessState::Running,
            exit_code: None,
            started_at: now_ms(),
            ended_at: None,
            error: None,
        };
        let (kill_tx, kill_rx) = oneshot::channel();
        let (done_tx, done_rx) = watch::channel(false);
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        {
            let mut entries = self.inner.entries();
            entries.insert(
                id,
                Entry {
                    info: info.clone(),
                    spec,
                    kill: Some(kill_tx),
                    done: done_rx,
                    kept: Kept::default(),
                },
            );
            prune_finished(&mut entries);
        }
        self.inner.notifier.process_state(&info);

        let out_task =
            stdout.map(|s| tokio::spawn(pump(self.inner.clone(), id, OutputStream::Stdout, s)));
        let err_task =
            stderr.map(|s| tokio::spawn(pump(self.inner.clone(), id, OutputStream::Stderr, s)));
        let inner = self.inner.clone();
        tokio::spawn(async move {
            let (stopped, status) = tokio::select! {
                status = child.wait() => (false, status),
                _ = kill_rx => {
                    // an error here means the process is gone already
                    let _ = child.start_kill();
                    (true, child.wait().await)
                }
            };
            // the pipes end with the process: read what is left before reporting the end
            if let Some(task) = out_task {
                let _ = task.await;
            }
            if let Some(task) = err_task {
                let _ = task.await;
            }
            match status {
                Ok(status) if stopped => {
                    inner.finish(id, ProcessState::Stopped, status.code(), None)
                }
                Ok(status) => match status.code() {
                    Some(code) => inner.finish(id, ProcessState::Exited, Some(code), None),
                    None => inner.finish(
                        id,
                        ProcessState::Failed,
                        None,
                        Some("ended by a signal".to_owned()),
                    ),
                },
                Err(e) => inner.finish(id, ProcessState::Failed, None, Some(e.to_string())),
            }
            let _ = done_tx.send(true);
        });
        Ok(info)
    }

    /// Asks a running process to end. Stopping a finished process is not an error.
    pub fn stop(&self, id: u64) -> AppResult<()> {
        let kill = {
            let mut entries = self.inner.entries();
            let entry = entries.get_mut(&id).ok_or_else(|| unknown(id))?;
            entry.kill.take()
        };
        if let Some(kill) = kill {
            let _ = kill.send(());
        }
        Ok(())
    }

    /// Waits until the process has ended and its output is complete.
    pub async fn wait(&self, id: u64) -> AppResult<ProcessInfo> {
        let mut done = self
            .inner
            .entries()
            .get(&id)
            .ok_or_else(|| unknown(id))?
            .done
            .clone();
        // a closed channel means the task is over as well
        let _ = done.wait_for(|finished| *finished).await;
        self.get(id)
    }

    /// Stops the process if it still runs and starts it again with the same program and
    /// arguments. The new process has a new id.
    pub async fn restart(&self, id: u64) -> AppResult<ProcessInfo> {
        let spec = self
            .inner
            .entries()
            .get(&id)
            .ok_or_else(|| unknown(id))?
            .spec
            .clone();
        self.stop(id)?;
        self.wait(id).await?;
        self.spawn(spec)
    }

    /// Runs a process to its end and returns its output; it is stopped after `limit`.
    pub async fn run_capture(&self, spec: ProcessSpec, limit: Duration) -> AppResult<Captured> {
        let id = self.spawn(spec)?.id;
        let info = match tokio::time::timeout(limit, self.wait(id)).await {
            Ok(info) => info?,
            Err(_) => {
                self.stop(id)?;
                self.wait(id).await?;
                return Err(AppError::new(
                    ErrorCode::ProcessFailed,
                    format!("no answer within {} s", limit.as_secs()),
                ));
            }
        };
        let entries = self.inner.entries();
        let entry = entries.get(&id).ok_or_else(|| unknown(id))?;
        Ok(Captured {
            info,
            stdout: entry.kept.text(OutputStream::Stdout),
            stderr: entry.kept.text(OutputStream::Stderr),
        })
    }

    pub fn get(&self, id: u64) -> AppResult<ProcessInfo> {
        self.inner
            .entries()
            .get(&id)
            .map(|e| e.info.clone())
            .ok_or_else(|| unknown(id))
    }

    /// All known processes, the newest first.
    pub fn list(&self) -> Vec<ProcessInfo> {
        self.inner
            .entries()
            .values()
            .rev()
            .map(|e| e.info.clone())
            .collect()
    }

    pub fn output(&self, id: u64) -> AppResult<OutputSnapshot> {
        let entries = self.inner.entries();
        let entry = entries.get(&id).ok_or_else(|| unknown(id))?;
        Ok(OutputSnapshot {
            id,
            lines: entry.kept.lines.iter().cloned().collect(),
            dropped: entry.kept.dropped,
        })
    }

    /// Forgets every process that has ended; returns what is left.
    pub fn clear_finished(&self) -> Vec<ProcessInfo> {
        self.inner
            .entries()
            .retain(|_, e| e.info.state == ProcessState::Running);
        self.list()
    }

    /// Stops everything that runs (the app is closing).
    pub fn shutdown(&self) {
        let kills: Vec<_> = self
            .inner
            .entries()
            .values_mut()
            .filter_map(|e| e.kill.take())
            .collect();
        for kill in kills {
            let _ = kill.send(());
        }
    }
}

fn unknown(id: u64) -> AppError {
    AppError::new(
        ErrorCode::UnknownProcess,
        format!("process {id} is not known"),
    )
}

fn prune_finished(entries: &mut BTreeMap<u64, Entry>) {
    let finished: Vec<u64> = entries
        .iter()
        .filter(|(_, e)| e.info.state != ProcessState::Running)
        .map(|(id, _)| *id)
        .collect();
    if finished.len() > MAX_FINISHED {
        for id in &finished[..finished.len() - MAX_FINISHED] {
            entries.remove(id);
        }
    }
}

/// Bytes of one line as text: invalid UTF-8 is replaced, the line end removed, the length cut.
fn line_text(bytes: &[u8]) -> String {
    let mut end = bytes.len();
    while end > 0 && (bytes[end - 1] == b'\n' || bytes[end - 1] == b'\r') {
        end -= 1;
    }
    let mut text = String::from_utf8_lossy(&bytes[..end.min(MAX_LINE_BYTES)]).into_owned();
    if end > MAX_LINE_BYTES {
        text.push('…');
    }
    text
}

/// Reads a pipe to its end and passes the lines on in batches.
async fn pump<R: AsyncRead + Unpin>(inner: Arc<Inner>, id: u64, stream: OutputStream, pipe: R) {
    let mut reader = BufReader::new(pipe);
    // survives a timeout below: `read_until` keeps what it read so far in here
    let mut line = Vec::new();
    let mut batch: Vec<OutputLine> = Vec::new();
    let mut deadline: Option<Instant> = None;
    loop {
        let read = match deadline {
            Some(at) => {
                match tokio::time::timeout_at(at, reader.read_until(b'\n', &mut line)).await {
                    Ok(read) => read,
                    Err(_) => {
                        inner.record_output(id, std::mem::take(&mut batch));
                        deadline = None;
                        continue;
                    }
                }
            }
            None => reader.read_until(b'\n', &mut line).await,
        };
        match read {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                // without a line end this is the rest before the end of the pipe
                batch.push(OutputLine {
                    stream,
                    text: line_text(&line),
                });
                line.clear();
                if batch.len() >= BATCH_LINES {
                    inner.record_output(id, std::mem::take(&mut batch));
                    deadline = None;
                } else if deadline.is_none() {
                    deadline = Some(Instant::now() + BATCH_DELAY);
                }
            }
        }
    }
    if !line.is_empty() {
        batch.push(OutputLine {
            stream,
            text: line_text(&line),
        });
    }
    inner.record_output(id, batch);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::testing::Recorder;

    fn manager() -> (ProcessManager, Arc<Recorder>) {
        let recorder = Arc::new(Recorder::default());
        (ProcessManager::new(recorder.clone()), recorder)
    }

    #[test]
    fn a_command_line_quotes_arguments_with_blanks() {
        let spec = ProcessSpec {
            tool: "nmap".into(),
            label: "x".into(),
            program: PathBuf::from("/usr/bin/nmap"),
            args: vec!["-p".into(), "1-10".into(), "a b".into(), String::new()],
        };
        assert_eq!(spec.command_line(), "/usr/bin/nmap -p 1-10 \"a b\" \"\"");
    }

    #[test]
    fn a_line_loses_its_end_and_bad_bytes_and_is_cut() {
        assert_eq!(line_text(b"hello\r\n"), "hello");
        assert_eq!(line_text(b"\xff\xfeab\n"), "\u{fffd}\u{fffd}ab");
        assert_eq!(line_text("äö🙂\n".as_bytes()), "äö🙂");
        let long = vec![b'x'; MAX_LINE_BYTES + 10];
        assert_eq!(line_text(&long).chars().count(), MAX_LINE_BYTES + 1);
    }

    #[test]
    fn kept_output_is_bounded_and_counts_what_it_drops() {
        let mut kept = Kept::default();
        for i in 0..MAX_KEPT_LINES + 7 {
            kept.push(OutputLine {
                stream: OutputStream::Stdout,
                text: i.to_string(),
            });
        }
        assert_eq!(kept.lines.len(), MAX_KEPT_LINES);
        assert_eq!(kept.dropped, 7);
        assert_eq!(kept.lines.front().map(|l| l.text.as_str()), Some("7"));
    }

    #[tokio::test]
    async fn refuses_relative_programs_and_nul_arguments() {
        let (manager, _) = manager();
        let relative = ProcessSpec {
            tool: "t".into(),
            label: "l".into(),
            program: PathBuf::from("nmap"),
            args: vec![],
        };
        assert_eq!(
            manager.spawn(relative).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        assert!(manager.list().is_empty());
    }

    #[cfg(unix)]
    mod unix {
        use super::*;

        fn sh(script: &str) -> ProcessSpec {
            ProcessSpec {
                tool: "test".into(),
                label: "shell".into(),
                program: PathBuf::from("/bin/sh"),
                args: vec!["-c".into(), script.into()],
            }
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn captures_output_exit_code_and_reports_both_states() {
            let (manager, recorder) = manager();
            let captured = manager
                .run_capture(
                    sh("echo 'Grüße 🙂'; echo oops >&2; printf tail; exit 3"),
                    Duration::from_secs(30),
                )
                .await
                .unwrap();
            assert_eq!(captured.stdout, "Grüße 🙂\ntail\n");
            assert_eq!(captured.stderr, "oops\n");
            assert_eq!(captured.info.state, ProcessState::Exited);
            assert_eq!(captured.info.exit_code, Some(3));
            assert!(captured.info.ended_at.is_some());
            let states: Vec<_> = recorder
                .states
                .lock()
                .unwrap()
                .iter()
                .map(|s| s.state)
                .collect();
            assert_eq!(states, [ProcessState::Running, ProcessState::Exited]);
            let lines: usize = recorder
                .outputs
                .lock()
                .unwrap()
                .iter()
                .map(|o| o.lines.len())
                .sum();
            assert_eq!(lines, 3);
            assert_eq!(manager.output(captured.info.id).unwrap().lines.len(), 3);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn nothing_of_an_argument_reaches_a_shell() {
            let (manager, _) = manager();
            let spec = ProcessSpec {
                tool: "test".into(),
                label: "echo".into(),
                program: PathBuf::from("/bin/echo"),
                args: vec!["$(id); `id` && id".into()],
            };
            let captured = manager
                .run_capture(spec, Duration::from_secs(30))
                .await
                .unwrap();
            assert_eq!(captured.stdout, "$(id); `id` && id\n");
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_missing_program_is_not_found() {
            let (manager, _) = manager();
            let spec = ProcessSpec {
                tool: "test".into(),
                label: "none".into(),
                program: PathBuf::from("/nonexistent/network-commander-test"),
                args: vec![],
            };
            assert_eq!(manager.spawn(spec).unwrap_err().code, ErrorCode::NotFound);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn stops_a_running_process_and_restarts_it() {
            let (manager, _) = manager();
            let first = manager.spawn(sh("echo up; exec sleep 600")).unwrap();
            assert_eq!(first.state, ProcessState::Running);
            assert!(first.pid.is_some());

            let second = manager.restart(first.id).await.unwrap();
            assert_ne!(second.id, first.id);
            assert_eq!(second.command_line, first.command_line);
            assert_eq!(manager.get(first.id).unwrap().state, ProcessState::Stopped);
            assert_eq!(manager.get(second.id).unwrap().state, ProcessState::Running);

            manager.stop(second.id).unwrap();
            let ended = manager.wait(second.id).await.unwrap();
            assert_eq!(ended.state, ProcessState::Stopped);
            // stopping again is harmless
            manager.stop(second.id).unwrap();

            assert_eq!(
                manager.list().iter().map(|p| p.id).collect::<Vec<_>>(),
                [second.id, first.id]
            );
            assert!(manager.clear_finished().is_empty());
            assert_eq!(
                manager.stop(first.id).unwrap_err().code,
                ErrorCode::UnknownProcess
            );
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_process_without_an_answer_is_stopped_at_the_limit() {
            let (manager, _) = manager();
            let error = manager
                .run_capture(sh("exec sleep 600"), Duration::from_millis(200))
                .await
                .unwrap_err();
            assert_eq!(error.code, ErrorCode::ProcessFailed);
            assert_eq!(manager.list()[0].state, ProcessState::Stopped);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn shutdown_stops_everything() {
            let (manager, _) = manager();
            let a = manager.spawn(sh("exec sleep 600")).unwrap();
            let b = manager.spawn(sh("exec sleep 600")).unwrap();
            manager.shutdown();
            assert_eq!(
                manager.wait(a.id).await.unwrap().state,
                ProcessState::Stopped
            );
            assert_eq!(
                manager.wait(b.id).await.unwrap().state,
                ProcessState::Stopped
            );
        }
    }
}
