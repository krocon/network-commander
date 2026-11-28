//! Tool installer (prompt 014): installs missing tools with the system package manager, on an
//! explicit, confirmed request only.
//!
//! The frontend sends tool ids and `confirmed`, nothing else. Package names, flags, environment
//! variables and the folders package managers are looked for in are constants here; the program
//! that runs is the absolute path of a package manager (or `pkexec`) that was found, with a fixed
//! argument list – never a shell. What needs a terminal (a password on stdin) is only shown as a
//! command to copy. Design: `prompts/done/014-tool-installer-backend.design.md`.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::installer::{
    InstallEligibility, InstallPlan, InstallRunState, InstallStatus, InstallStepState,
    InstallToolResult, PackageManagerId, PackageManagerInfo, ToolInstallStep,
};
use crate::models::{now_ms, NewEvent, OutputLine, ProcessState, Severity, ToolId, ToolStatus};
use crate::services::event_log::EventLog;
use crate::services::process_manager::{ProcessManager, ProcessSpec};
use crate::services::tool_service::{is_executable, search_dirs, tool_def, ToolService};
use crate::services::Notifier;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::sync::watch;

/// State changes of the installer, payload [`InstallStatus`].
pub const EVENT_INSTALL: &str = "tools://install";
/// `ProcessInfo.tool` of installer processes.
pub const PROCESS_TOOL: &str = "installer";
/// Per package: `brew install wireshark` with its dependencies or the Wireshark download on a
/// slow line can take long; a hanging package manager must not block the installer forever.
pub const STEP_LIMIT: Duration = Duration::from_secs(15 * 60);
/// Longest message taken from a package manager's output.
const MAX_MESSAGE: usize = 300;

/// `env` is only taken from these places (it passes `DEBIAN_FRONTEND` through `pkexec`).
const ENV_PATHS: [&str; 2] = ["/usr/bin/env", "/bin/env"];

const BREW_ENV: [(&str, &str); 4] = [
    // fail instead of waiting for an answer that cannot come (stdin is null)
    ("NONINTERACTIVE", "1"),
    // no `brew update` of several minutes before the first package
    ("HOMEBREW_NO_AUTO_UPDATE", "1"),
    ("HOMEBREW_NO_ENV_HINTS", "1"),
    // no ANSI codes in the process panel
    ("HOMEBREW_NO_COLOR", "1"),
];

const WINGET_FLAGS: [&str; 6] = [
    "--exact",
    "--source",
    "winget",
    "--accept-package-agreements",
    "--accept-source-agreements",
    // only winget's own questions; the UAC prompt of an installer still appears
    "--disable-interactivity",
];

const APT_FLAGS: [&str; 8] = [
    "install",
    "-y",
    "-q",
    "-o",
    "DPkg::Lock::Timeout=120",
    "-o",
    "Dpkg::Options::=--force-confdef",
    "-o",
];
const APT_LAST_FLAG: &str = "Dpkg::Options::=--force-confold";

/// winget exit codes (HRESULTs, `returnCodes.md` of winget-cli) as Rust reads them.
mod winget_code {
    pub const UPDATE_NOT_APPLICABLE: i32 = 0x8A15_002B_u32 as i32;
    pub const PACKAGE_ALREADY_INSTALLED: i32 = 0x8A15_0061_u32 as i32;
    pub const INSTALL_ALREADY_INSTALLED: i32 = 0x8A15_010D_u32 as i32;
    pub const REBOOT_REQUIRED_TO_FINISH: i32 = 0x8A15_0109_u32 as i32;
    pub const REBOOT_INITIATED: i32 = 0x8A15_010B_u32 as i32;
    pub const CANCELLED_BY_USER: i32 = 0x8A15_010C_u32 as i32;
    pub const INSTALL_IN_PROGRESS: i32 = 0x8A15_0102_u32 as i32;
    pub const PACKAGE_IN_USE: i32 = 0x8A15_0101_u32 as i32;
    pub const REBOOT_REQUIRED_FOR_INSTALL: i32 = 0x8A15_010A_u32 as i32;
    pub const NO_APPLICATIONS_FOUND: i32 = 0x8A15_0014_u32 as i32;
    pub const NO_APPLICABLE_INSTALLER: i32 = 0x8A15_0010_u32 as i32;
}

/// Where the installer looks: the OS (`std::env::consts::OS` or a test value) and folders.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Platform {
    pub os: String,
    /// Where tools are looked for after an installation (as tool detection does).
    pub dirs: Vec<PathBuf>,
    /// Usual folders of the package managers, searched after `dirs`.
    pub manager_dirs: Vec<PathBuf>,
}

impl Platform {
    pub fn current() -> Self {
        let os = std::env::consts::OS.to_owned();
        let mut manager_dirs: Vec<PathBuf> = Vec::new();
        match os.as_str() {
            "macos" => {
                for d in ["/opt/homebrew/bin", "/usr/local/bin"] {
                    manager_dirs.push(PathBuf::from(d));
                }
            }
            "windows" => {
                // an app started from the Start menu often lacks this one in `PATH`
                if let Some(local) = std::env::var_os("LOCALAPPDATA") {
                    manager_dirs.push(Path::new(&local).join("Microsoft").join("WindowsApps"));
                }
            }
            _ => {
                for d in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
                    manager_dirs.push(PathBuf::from(d));
                }
            }
        }
        Self {
            os,
            dirs: search_dirs(std::env::var_os("PATH").as_deref()),
            manager_dirs,
        }
    }
}

/// The package managers (and helpers) that were found, as absolute paths.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FoundPrograms {
    pub brew: Option<PathBuf>,
    pub winget: Option<PathBuf>,
    pub apt_get: Option<PathBuf>,
    pub dnf: Option<PathBuf>,
    pub pacman: Option<PathBuf>,
    pub zypper: Option<PathBuf>,
    pub pkexec: Option<PathBuf>,
    pub env: Option<PathBuf>,
}

fn present(path: &Path, os: &str) -> bool {
    if os == "windows" {
        // `winget.exe` in WindowsApps is an app execution alias: a reparse point `metadata()`
        // may not follow
        return path.is_file()
            || std::fs::symlink_metadata(path)
                .map(|m| !m.is_dir())
                .unwrap_or(false);
    }
    is_executable(path)
}

fn find_in(name: &str, platform: &Platform) -> Option<PathBuf> {
    let file = if platform.os == "windows" {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    platform
        .dirs
        .iter()
        .chain(platform.manager_dirs.iter())
        .filter(|d| d.is_absolute())
        .map(|d| d.join(&file))
        .find(|p| present(p, &platform.os))
}

/// Looks for the package managers of the platform.
pub fn locate_programs(platform: &Platform) -> FoundPrograms {
    let mut found = FoundPrograms::default();
    match platform.os.as_str() {
        "macos" => found.brew = find_in("brew", platform),
        "windows" => found.winget = find_in("winget", platform),
        "linux" => {
            found.apt_get = find_in("apt-get", platform);
            found.dnf = find_in("dnf", platform);
            found.pacman = find_in("pacman", platform);
            found.zypper = find_in("zypper", platform);
            found.pkexec = find_in("pkexec", platform);
            found.env = ENV_PATHS
                .iter()
                .map(PathBuf::from)
                .find(|p| is_executable(p));
        }
        _ => {}
    }
    found
}

/// The package manager to use: on Linux the first of apt-get, dnf, pacman, zypper.
fn manager_of(os: &str, found: &FoundPrograms) -> Option<(PackageManagerId, PathBuf)> {
    let candidates: Vec<(PackageManagerId, &Option<PathBuf>)> = match os {
        "macos" => vec![(PackageManagerId::Homebrew, &found.brew)],
        "windows" => vec![(PackageManagerId::Winget, &found.winget)],
        "linux" => vec![
            (PackageManagerId::Apt, &found.apt_get),
            (PackageManagerId::Dnf, &found.dnf),
            (PackageManagerId::Pacman, &found.pacman),
            (PackageManagerId::Zypper, &found.zypper),
        ],
        _ => Vec::new(),
    };
    candidates
        .into_iter()
        .find_map(|(id, path)| path.clone().map(|p| (id, p)))
}

fn manager_name(id: PackageManagerId) -> &'static str {
    match id {
        PackageManagerId::Homebrew => "Homebrew",
        PackageManagerId::Winget => "winget",
        PackageManagerId::Apt => "apt-get",
        PackageManagerId::Dnf => "dnf",
        PackageManagerId::Pacman => "pacman",
        PackageManagerId::Zypper => "zypper",
    }
}

/// A package of the whitelist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Package {
    pub name: &'static str,
    /// A Homebrew cask (GUI app with its own installer).
    pub cask: bool,
}

const fn pkg(name: &'static str) -> Package {
    Package { name, cask: false }
}

/// The whitelist: which package brings which tool, per package manager.
pub fn package(manager: PackageManagerId, tool: ToolId) -> Package {
    use PackageManagerId as M;
    use ToolId as T;
    match (manager, tool) {
        // the formula has the command line tools only; the GUI is the cask (formerly `wireshark`)
        (M::Homebrew, T::Tshark) => pkg("wireshark"),
        (M::Homebrew, T::Wireshark) => Package {
            name: "wireshark-app",
            cask: true,
        },
        (M::Homebrew, T::Nmap) => pkg("nmap"),
        (M::Homebrew, T::Iperf3) => pkg("iperf3"),
        // one installer for both
        (M::Winget, T::Tshark | T::Wireshark) => pkg("WiresharkFoundation.Wireshark"),
        (M::Winget, T::Nmap) => pkg("Insecure.Nmap"),
        (M::Winget, T::Iperf3) => pkg("ar51an.iPerf3"),
        (M::Apt, T::Tshark) => pkg("tshark"),
        (M::Apt, T::Wireshark) => pkg("wireshark"),
        (M::Dnf | M::Pacman, T::Tshark) => pkg("wireshark-cli"),
        (M::Dnf, T::Wireshark) => pkg("wireshark"),
        (M::Pacman, T::Wireshark) => pkg("wireshark-qt"),
        // openSUSE: `wireshark` contains tshark, the GUI is separate
        (M::Zypper, T::Tshark) => pkg("wireshark"),
        (M::Zypper, T::Wireshark) => pkg("wireshark-ui-qt"),
        (M::Zypper, T::Iperf3) => pkg("iperf"),
        (M::Apt | M::Dnf | M::Pacman | M::Zypper, T::Nmap) => pkg("nmap"),
        (M::Apt | M::Dnf | M::Pacman, T::Iperf3) => pkg("iperf3"),
    }
}

fn download_page(tool: ToolId) -> &'static str {
    match tool {
        ToolId::Tshark | ToolId::Wireshark => "https://www.wireshark.org/download.html",
        ToolId::Nmap => "https://nmap.org/download",
        ToolId::Iperf3 => "https://github.com/esnet/iperf",
    }
}

fn is_linux_manager(id: PackageManagerId) -> bool {
    matches!(
        id,
        PackageManagerId::Apt
            | PackageManagerId::Dnf
            | PackageManagerId::Pacman
            | PackageManagerId::Zypper
    )
}

/// Can the app run the package manager here (Linux: with `pkexec`, apt also with `env`)?
fn can_elevate(id: PackageManagerId, found: &FoundPrograms) -> bool {
    found.pkexec.is_some() && (id != PackageManagerId::Apt || found.env.is_some())
}

/// The terminal command for some packages of one kind (display and copy only).
fn terminal_command(manager: PackageManagerId, names: &[&str], cask: bool) -> Vec<String> {
    let list = names.join(" ");
    match manager {
        PackageManagerId::Homebrew if cask => vec![format!("brew install --cask {list}")],
        PackageManagerId::Homebrew => vec![format!("brew install {list}")],
        PackageManagerId::Winget => names
            .iter()
            .map(|n| {
                format!(
                    "winget install --id {n} --exact --source winget \
                     --accept-package-agreements --accept-source-agreements"
                )
            })
            .collect(),
        PackageManagerId::Apt => vec![format!("sudo apt-get install -y {list}")],
        PackageManagerId::Dnf => vec![format!("sudo dnf install -y {list}")],
        PackageManagerId::Pacman => vec![format!("sudo pacman -S --needed {list}")],
        PackageManagerId::Zypper => vec![format!("sudo zypper install {list}")],
    }
}

/// One command for several steps: formulas, then casks; Windows one line per package.
fn joined_command(manager: PackageManagerId, steps: &[&ToolInstallStep]) -> Option<String> {
    let mut plain: Vec<&str> = Vec::new();
    let mut casks: Vec<&str> = Vec::new();
    for step in steps {
        let p = package(manager, step.tool);
        let list = if p.cask { &mut casks } else { &mut plain };
        if !list.contains(&p.name) {
            list.push(p.name);
        }
    }
    let mut lines = Vec::new();
    if !plain.is_empty() {
        lines.extend(terminal_command(manager, &plain, false));
    }
    if !casks.is_empty() {
        lines.extend(terminal_command(manager, &casks, true));
    }
    if lines.is_empty() {
        return None;
    }
    let separator = if manager == PackageManagerId::Winget {
        "\n"
    } else {
        " && "
    };
    Some(lines.join(separator))
}

fn post_install_note(os: &str, tool: ToolId) -> Option<String> {
    let capture = matches!(tool, ToolId::Tshark | ToolId::Wireshark);
    match os {
        "macos" if capture => Some(
            "Für Live-Mitschnitte ohne root: im Terminal `brew install --cask wireshark-chmodbpf` \
             (fragt nach dem Administrator-Passwort) und neu anmelden."
                .to_owned(),
        ),
        "windows" if capture || tool == ToolId::Nmap => Some(
            "Für Live-Mitschnitte wird Npcap gebraucht (https://npcap.com); der Installer richtet \
             es nicht still mit ein."
                .to_owned(),
        ),
        "linux" if capture => Some(
            "Für Live-Mitschnitte ohne root: `sudo usermod -aG wireshark $USER` und neu anmelden \
             (Debian/Ubuntu vorher `sudo dpkg-reconfigure wireshark-common` → Ja)."
                .to_owned(),
        ),
        _ => None,
    }
}

fn fallback_hint(os: &str) -> String {
    let pages =
        "Download-Seiten: https://www.wireshark.org/download.html, https://nmap.org/download, \
                 https://github.com/esnet/iperf";
    match os {
        "macos" => {
            format!("Homebrew wurde nicht gefunden (Installation: https://brew.sh). {pages}")
        }
        "windows" => {
            format!("winget wurde nicht gefunden (App-Installer aus dem Microsoft Store). {pages}")
        }
        "linux" => format!(
            "Kein unterstützter Paketmanager gefunden (apt-get, dnf, pacman, zypper). {pages}"
        ),
        _ => format!("Für dieses Betriebssystem gibt es keine Installation aus der App. {pages}"),
    }
}

/// The plan for `requested` (each tool once, in the order of [`ToolId::ALL`]). Pure: what was
/// found and detected comes in as arguments.
pub fn build_plan(
    os: &str,
    found: &FoundPrograms,
    statuses: &[ToolStatus],
    requested: &[ToolId],
) -> InstallPlan {
    let manager = manager_of(os, found);
    let tools: Vec<ToolId> = ToolId::ALL
        .into_iter()
        .filter(|t| requested.contains(t))
        .collect();
    let installed = |tool: ToolId| statuses.iter().any(|s| s.id == tool && s.available);

    let steps: Vec<ToolInstallStep> = tools
        .iter()
        .map(|&tool| {
            let tool_name = tool_def(tool).name.to_owned();
            let already_installed = installed(tool);
            let post_install_note = post_install_note(os, tool);
            let Some((id, _)) = &manager else {
                return ToolInstallStep {
                    tool,
                    tool_name,
                    package_id: tool.as_str().to_owned(),
                    display_command: format!("Download: {}", download_page(tool)),
                    eligibility: InstallEligibility::ManualTerminal,
                    requires_admin: false,
                    already_installed,
                    reason: Some(fallback_hint(os)),
                    post_install_note,
                };
            };
            let id = *id;
            let p = package(id, tool);
            let display_command = terminal_command(id, &[p.name], p.cask).join("\n");
            let (eligibility, requires_admin, reason) = match id {
                PackageManagerId::Homebrew if p.cask => (
                    InstallEligibility::ManualTerminal,
                    true,
                    Some(
                        "Der Wireshark-Installer fragt nach dem Administrator-Passwort; das geht \
                         nur im Terminal."
                            .to_owned(),
                    ),
                ),
                PackageManagerId::Homebrew => (InstallEligibility::Direct, false, None),
                PackageManagerId::Winget if tool == ToolId::Iperf3 => {
                    (InstallEligibility::Direct, false, None)
                }
                PackageManagerId::Winget => (
                    InstallEligibility::ElevatedPrompt,
                    true,
                    Some("Windows fragt nach Administratorrechten (UAC).".to_owned()),
                ),
                _ if can_elevate(id, found) => (
                    InstallEligibility::ElevatedPrompt,
                    true,
                    Some("Das System fragt nach dem Administrator-Passwort (Polkit).".to_owned()),
                ),
                _ => (
                    InstallEligibility::ManualTerminal,
                    true,
                    Some(
                        "pkexec wurde nicht gefunden: den Befehl im Terminal ausführen.".to_owned(),
                    ),
                ),
            };
            ToolInstallStep {
                tool,
                tool_name,
                package_id: p.name.to_owned(),
                display_command,
                eligibility,
                requires_admin,
                already_installed,
                reason,
                post_install_note,
            }
        })
        .collect();

    let (combined_command, manual_command) = match &manager {
        Some((id, _)) => {
            let missing: Vec<&ToolInstallStep> =
                steps.iter().filter(|s| !s.already_installed).collect();
            let manual: Vec<&ToolInstallStep> = missing
                .iter()
                .copied()
                .filter(|s| s.eligibility == InstallEligibility::ManualTerminal)
                .collect();
            (joined_command(*id, &missing), joined_command(*id, &manual))
        }
        None => (None, None),
    };
    InstallPlan {
        os: os.to_owned(),
        manager: manager.as_ref().map(|(id, path)| PackageManagerInfo {
            id: *id,
            name: manager_name(*id).to_owned(),
            executable_path: path.display().to_string(),
            elevation_tool: if is_linux_manager(*id) {
                found.pkexec.as_ref().map(|p| p.display().to_string())
            } else {
                None
            },
        }),
        steps,
        combined_command,
        manual_command,
        fallback_hint: if manager.is_none() {
            Some(fallback_hint(os))
        } else {
            None
        },
    }
}

fn is_executable_step(step: &ToolInstallStep) -> bool {
    !step.already_installed && step.eligibility != InstallEligibility::ManualTerminal
}

/// What runs for one package: program and arguments from the constants and the found paths only.
/// `None` for what needs a terminal.
pub fn process_spec(
    manager: PackageManagerId,
    found: &FoundPrograms,
    package: Package,
    label: String,
) -> Option<ProcessSpec> {
    let name = package.name.to_owned();
    let path = |p: &Option<PathBuf>| p.as_ref().map(|p| p.display().to_string());
    let (program, args, env): (PathBuf, Vec<String>, Vec<(String, String)>) = match manager {
        PackageManagerId::Homebrew => {
            if package.cask {
                return None;
            }
            (
                found.brew.clone()?,
                vec!["install".into(), name],
                BREW_ENV
                    .iter()
                    .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                    .collect(),
            )
        }
        PackageManagerId::Winget => {
            let mut args = vec!["install".to_owned(), "--id".to_owned(), name];
            args.extend(WINGET_FLAGS.iter().map(|f| (*f).to_owned()));
            (found.winget.clone()?, args, Vec::new())
        }
        PackageManagerId::Apt => {
            // `pkexec` resets the environment: `env` passes DEBIAN_FRONTEND on (no shell)
            let mut args = vec![
                path(&found.env)?,
                "DEBIAN_FRONTEND=noninteractive".to_owned(),
                path(&found.apt_get)?,
            ];
            args.extend(APT_FLAGS.iter().map(|f| (*f).to_owned()));
            args.push(APT_LAST_FLAG.to_owned());
            args.push(name);
            (found.pkexec.clone()?, args, Vec::new())
        }
        PackageManagerId::Dnf => (
            found.pkexec.clone()?,
            vec![path(&found.dnf)?, "install".into(), "-y".into(), name],
            Vec::new(),
        ),
        PackageManagerId::Pacman => (
            found.pkexec.clone()?,
            vec![
                path(&found.pacman)?,
                "-S".into(),
                "--needed".into(),
                "--noconfirm".into(),
                name,
            ],
            Vec::new(),
        ),
        PackageManagerId::Zypper => (
            found.pkexec.clone()?,
            vec![
                path(&found.zypper)?,
                "--non-interactive".into(),
                "install".into(),
                name,
            ],
            Vec::new(),
        ),
    };
    if !program.is_absolute() {
        return None;
    }
    Some(ProcessSpec {
        tool: PROCESS_TOOL.to_owned(),
        label,
        program,
        args,
        env,
        observe_only: false,
        no_restart: true,
    })
}

fn cut(text: &str) -> String {
    let text = text.trim();
    if text.len() <= MAX_MESSAGE {
        return text.to_owned();
    }
    let mut end = MAX_MESSAGE;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

/// The most telling line of a failed run: the last error line, else the last line.
fn error_line(output: &[OutputLine]) -> Option<String> {
    let is_error = |t: &str| {
        let t = t.trim_start();
        t.starts_with("E: ") || t.starts_with("Error") || t.starts_with("error")
    };
    output
        .iter()
        .rev()
        .find(|l| is_error(&l.text))
        .or_else(|| output.iter().rev().find(|l| !l.text.trim().is_empty()))
        .map(|l| cut(&l.text))
}

fn outdated_lists_hint(manager: PackageManagerId, output: &[OutputLine]) -> Option<&'static str> {
    let has = |needle: &str| output.iter().any(|l| l.text.contains(needle));
    match manager {
        PackageManagerId::Apt
            if has("Unable to locate package") || has("has no installation candidate") =>
        {
            Some("Paketlisten veraltet? Im Terminal: sudo apt-get update")
        }
        PackageManagerId::Pacman if has("target not found") || has("404") => {
            Some("Paketdatenbank veraltet? Im Terminal: sudo pacman -Syu")
        }
        _ => None,
    }
}

/// How a package manager's exit code reads for the user: success, and a message.
pub fn interpret_exit(
    manager: PackageManagerId,
    code: i32,
    output: &[OutputLine],
) -> (bool, Option<String>) {
    if manager == PackageManagerId::Winget {
        use winget_code as w;
        let (ok, text) = match code {
            0 => return (true, None),
            w::UPDATE_NOT_APPLICABLE => (true, "bereits aktuell"),
            w::PACKAGE_ALREADY_INSTALLED => (true, "bereits installiert"),
            w::INSTALL_ALREADY_INSTALLED => (true, "eine andere Version ist bereits installiert"),
            w::REBOOT_REQUIRED_TO_FINISH => (true, "Windows-Neustart nötig, um abzuschließen"),
            w::REBOOT_INITIATED => (true, "Windows startet neu, um abzuschließen"),
            w::CANCELLED_BY_USER => (false, "Installation abgebrochen (UAC oder Installer)"),
            w::INSTALL_IN_PROGRESS => (false, "Eine andere Installation läuft gerade"),
            w::PACKAGE_IN_USE => (false, "Das Programm läuft noch; bitte schließen"),
            w::REBOOT_REQUIRED_FOR_INSTALL => (false, "Erst Windows neu starten, dann erneut"),
            w::NO_APPLICATIONS_FOUND => (false, "Paket im winget-Katalog nicht gefunden"),
            w::NO_APPLICABLE_INSTALLER => (false, "Kein passender Installer für dieses System"),
            _ => {
                let hex = format!("0x{:08X}", code as u32);
                return (
                    false,
                    Some(format!(
                        "winget endete mit Code {hex} (Erklärung: winget error {hex})"
                    )),
                );
            }
        };
        return (ok, Some(text.to_owned()));
    }
    if code == 0 {
        return (true, None);
    }
    if is_linux_manager(manager) {
        match code {
            126 => {
                return (
                    false,
                    Some("Anmeldung abgebrochen oder nicht berechtigt (pkexec)".to_owned()),
                )
            }
            127 => {
                return (
                    false,
                    Some(
                        "Anmeldung fehlgeschlagen oder kein Polkit-Agent aktiv (pkexec)".to_owned(),
                    ),
                )
            }
            _ => {}
        }
    }
    let mut message = format!("{} endete mit Code {code}", manager_name(manager));
    if let Some(line) = error_line(output) {
        message.push_str(": ");
        message.push_str(&line);
    }
    if let Some(hint) = outdated_lists_hint(manager, output) {
        message.push_str(" – ");
        message.push_str(hint);
    }
    (false, Some(message))
}

/// The run state once every executed package has a result.
fn final_state(
    results: &[InstallToolResult],
    executed: &[usize],
    cancelled: bool,
) -> InstallRunState {
    if cancelled {
        return InstallRunState::Cancelled;
    }
    let ok = executed
        .iter()
        .filter(|&&i| results[i].state == InstallStepState::Succeeded)
        .count();
    if ok == executed.len() {
        InstallRunState::Completed
    } else if ok > 0 {
        InstallRunState::PartialFailure
    } else {
        InstallRunState::Failed
    }
}

/// Packages to run, each with the result rows (tools) it serves.
struct Group {
    package: Package,
    rows: Vec<usize>,
    tool_names: Vec<String>,
    display_command: String,
}

struct Run {
    status: InstallStatus,
    /// A run is starting or running (set before the first `await` of `start`).
    busy: bool,
    cancel: bool,
    current_process: Option<u64>,
    task: Option<tokio::task::JoinHandle<()>>,
    next_run_id: u64,
}

struct Inner {
    tools: ToolService,
    processes: ProcessManager,
    events: EventLog,
    notifier: Arc<dyn Notifier>,
    /// `None` = the real platform, read on every call (`PATH` may change).
    platform: Option<Platform>,
    run: Mutex<Run>,
    watch: watch::Sender<InstallStatus>,
}

impl Inner {
    fn run(&self) -> MutexGuard<'_, Run> {
        self.run.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn platform(&self) -> Platform {
        self.platform.clone().unwrap_or_else(Platform::current)
    }

    /// Changes the status and announces it.
    fn update(&self, change: impl FnOnce(&mut Run)) {
        let status = {
            let mut run = self.run();
            change(&mut run);
            run.status.clone()
        };
        self.announce(status);
    }

    fn announce(&self, status: InstallStatus) {
        match serde_json::to_value(&status) {
            Ok(value) => self.notifier.module_event(EVENT_INSTALL, value),
            Err(e) => log::warn!("install status could not be serialised: {e}"),
        }
        self.watch.send_replace(status);
    }
}

#[derive(Clone)]
pub struct ToolInstallerService {
    inner: Arc<Inner>,
}

impl ToolInstallerService {
    pub fn new(
        tools: ToolService,
        processes: ProcessManager,
        events: EventLog,
        notifier: Arc<dyn Notifier>,
    ) -> Self {
        Self::with_platform(tools, processes, events, notifier, None)
    }

    /// With a fixed platform (tests: another OS, folders in a tempdir).
    pub fn with_platform(
        tools: ToolService,
        processes: ProcessManager,
        events: EventLog,
        notifier: Arc<dyn Notifier>,
        platform: Option<Platform>,
    ) -> Self {
        let (watch, _) = watch::channel(InstallStatus::idle());
        Self {
            inner: Arc::new(Inner {
                tools,
                processes,
                events,
                notifier,
                platform,
                run: Mutex::new(Run {
                    status: InstallStatus::idle(),
                    busy: false,
                    cancel: false,
                    current_process: None,
                    task: None,
                    next_run_id: 1,
                }),
                watch,
            }),
        }
    }

    /// Every status change, for tests and other services.
    pub fn subscribe(&self) -> watch::Receiver<InstallStatus> {
        self.inner.watch.subscribe()
    }

    pub fn status(&self) -> InstallStatus {
        self.inner.run().status.clone()
    }

    async fn detect(&self, platform: &Platform) -> AppResult<Vec<ToolStatus>> {
        self.inner.tools.detect_all_in(&platform.dirs).await
    }

    /// The plan for `requested`, or for every missing tool when `None`.
    pub async fn plan(&self, requested: Option<Vec<ToolId>>) -> AppResult<InstallPlan> {
        let platform = self.inner.platform();
        let statuses = self.detect(&platform).await?;
        Ok(plan_for(&platform, &statuses, requested))
    }

    /// Starts an installation of `requested`; it runs in the background (event `tools://install`).
    pub async fn start(&self, requested: Vec<ToolId>, confirmed: bool) -> AppResult<InstallStatus> {
        if !confirmed {
            return Err(AppError::invalid("the installation has to be confirmed"));
        }
        if requested.is_empty() {
            return Err(AppError::invalid("no tool to install"));
        }
        {
            let mut run = self.inner.run();
            if run.busy {
                return Err(AppError::invalid("an installation is already running"));
            }
            run.busy = true;
            // from here on a `stop()` or `shutdown()` counts, also while the plan is made
            run.cancel = false;
        }
        match self.prepare(requested).await {
            Ok(status) => Ok(status),
            Err(e) => {
                self.inner.run().busy = false;
                Err(e)
            }
        }
    }

    async fn prepare(&self, requested: Vec<ToolId>) -> AppResult<InstallStatus> {
        let platform = self.inner.platform();
        let statuses = self.detect(&platform).await?;
        let found = locate_programs(&platform);
        let plan = build_plan(&platform.os, &found, &statuses, &requested);
        let Some(manager) = plan.manager.as_ref().map(|m| m.id) else {
            return Err(AppError::new(
                ErrorCode::Unsupported,
                plan.fallback_hint.unwrap_or_default(),
            ));
        };
        if !plan.steps.iter().any(is_executable_step) {
            let message = if plan.steps.iter().all(|s| s.already_installed) {
                "every requested tool is installed already".to_owned()
            } else {
                format!(
                    "these tools can only be installed in a terminal: {}",
                    plan.manual_command.clone().unwrap_or_default()
                )
            };
            return Err(AppError::new(ErrorCode::Unsupported, message));
        }

        let mut results = Vec::with_capacity(plan.steps.len());
        let mut groups: Vec<Group> = Vec::new();
        for (row, step) in plan.steps.iter().enumerate() {
            let (state, message) = if step.already_installed {
                (
                    InstallStepState::Skipped,
                    Some("bereits installiert".to_owned()),
                )
            } else if step.eligibility == InstallEligibility::ManualTerminal {
                (InstallStepState::Skipped, step.reason.clone())
            } else {
                let package = package(manager, step.tool);
                match groups.iter_mut().find(|g| g.package == package) {
                    Some(group) => {
                        group.rows.push(row);
                        group.tool_names.push(step.tool_name.clone());
                    }
                    None => groups.push(Group {
                        package,
                        rows: vec![row],
                        tool_names: vec![step.tool_name.clone()],
                        display_command: step.display_command.clone(),
                    }),
                }
                (InstallStepState::Pending, None)
            };
            results.push(InstallToolResult {
                tool: step.tool,
                package_id: step.package_id.clone(),
                state,
                process_id: None,
                exit_code: None,
                message,
            });
        }

        let status = {
            let mut run = self.inner.run();
            let run_id = run.next_run_id;
            run.next_run_id += 1;
            run.current_process = None;
            run.status = InstallStatus {
                run_id,
                state: InstallRunState::Running,
                current_tool: None,
                results,
                started_at: Some(now_ms()),
                ended_at: None,
                cancel_pending: false,
                tools: Vec::new(),
            };
            run.status.clone()
        };
        self.inner.announce(status.clone());
        let this = self.clone();
        let task =
            tokio::spawn(async move { this.execute(platform, found, manager, groups).await });
        self.inner.run().task = Some(task);
        Ok(status)
    }

    async fn execute(
        &self,
        platform: Platform,
        found: FoundPrograms,
        manager: PackageManagerId,
        groups: Vec<Group>,
    ) {
        let executed: Vec<usize> = groups.iter().flat_map(|g| g.rows.clone()).collect();
        for group in &groups {
            if self.inner.run().cancel {
                break;
            }
            let label = format!(
                "Installation: {} ({})",
                group.tool_names.join(", "),
                group.display_command
            );
            let outcome = self.run_group(manager, &found, group, label).await;
            let (state, process_id, exit_code, message) = outcome;
            self.inner.update(|run| {
                for &row in &group.rows {
                    let r = &mut run.status.results[row];
                    r.state = state;
                    r.process_id = process_id;
                    r.exit_code = exit_code;
                    r.message = message.clone();
                }
                run.status.current_tool = None;
                run.status.cancel_pending = false;
                run.current_process = None;
            });
        }
        self.finish(&platform, &executed).await;
    }

    /// Runs one package to its end.
    async fn run_group(
        &self,
        manager: PackageManagerId,
        found: &FoundPrograms,
        group: &Group,
        label: String,
    ) -> (InstallStepState, Option<u64>, Option<i32>, Option<String>) {
        let Some(spec) = process_spec(manager, found, group.package, label) else {
            return (
                InstallStepState::Failed,
                None,
                None,
                Some("kein ausführbarer Befehl für dieses Paket".to_owned()),
            );
        };
        let info = match self.inner.processes.spawn(spec) {
            Ok(info) => info,
            Err(e) => return (InstallStepState::Failed, None, None, Some(e.message)),
        };
        let id = info.id;
        // a `stop()` between the check in `execute` and here must still reach this process
        let cancel_now = {
            let mut run = self.inner.run();
            run.current_process = Some(id);
            run.status.current_tool = group.rows.first().map(|&r| run.status.results[r].tool);
            for &row in &group.rows {
                run.status.results[row].state = InstallStepState::Running;
                run.status.results[row].process_id = Some(id);
            }
            run.cancel
        };
        self.inner.announce(self.status());
        if cancel_now {
            let _ = self.inner.processes.stop(id);
        }

        let mut timed_out = false;
        let ended = match tokio::time::timeout(STEP_LIMIT, self.inner.processes.wait(id)).await {
            Ok(result) => result,
            Err(_) => {
                timed_out = true;
                let _ = self.inner.processes.stop(id);
                self.inner.processes.wait(id).await
            }
        };
        let info = match ended {
            Ok(info) => info,
            Err(e) => return (InstallStepState::Failed, Some(id), None, Some(e.message)),
        };
        let output = self
            .inner
            .processes
            .output(id)
            .map(|o| o.lines)
            .unwrap_or_default();
        let cancelled = self.inner.run().cancel;
        match (info.state, info.exit_code) {
            (ProcessState::Exited, Some(code)) => {
                let (ok, message) = interpret_exit(manager, code, &output);
                let state = if ok {
                    InstallStepState::Succeeded
                } else {
                    InstallStepState::Failed
                };
                (state, Some(id), Some(code), message)
            }
            _ if timed_out => (
                InstallStepState::Failed,
                Some(id),
                info.exit_code,
                Some(format!(
                    "Zeitlimit von {} Minuten überschritten",
                    STEP_LIMIT.as_secs() / 60
                )),
            ),
            (ProcessState::Stopped, _) => {
                if !cancelled {
                    // stopped in the process panel: that ends the whole run
                    self.inner.update(|run| {
                        run.cancel = true;
                        skip_pending(&mut run.status, "übersprungen (Installation abgebrochen)");
                    });
                }
                (
                    InstallStepState::Failed,
                    Some(id),
                    info.exit_code,
                    Some("abgebrochen".to_owned()),
                )
            }
            _ => (
                InstallStepState::Failed,
                Some(id),
                info.exit_code,
                Some(
                    info.error
                        .unwrap_or_else(|| "Prozess endete ohne Exit-Code".to_owned()),
                ),
            ),
        }
    }

    /// Detects the tools again, sets the end state and records one event.
    async fn finish(&self, platform: &Platform, executed: &[usize]) {
        let detected = match self.detect(platform).await {
            Ok(tools) => tools,
            Err(e) => {
                log::warn!(
                    "tool detection after the installation failed: {}",
                    e.message
                );
                Vec::new()
            }
        };
        let status = {
            let mut run = self.inner.run();
            let cancelled = run.cancel;
            if cancelled {
                skip_pending(&mut run.status, "übersprungen (Installation abgebrochen)");
            }
            for &row in executed {
                let r = &mut run.status.results[row];
                let found = detected.iter().any(|t| t.id == r.tool && t.available);
                if r.state == InstallStepState::Succeeded && !found && !detected.is_empty() {
                    let note =
                        "installiert, aber nicht gefunden – Pfad unter Tools & Integrations \
                                setzen oder die App neu starten";
                    r.message = Some(match r.message.take() {
                        Some(m) => format!("{m}; {note}"),
                        None => note.to_owned(),
                    });
                }
            }
            run.status.state = final_state(&run.status.results, executed, cancelled);
            run.status.current_tool = None;
            run.status.cancel_pending = false;
            run.status.ended_at = Some(now_ms());
            run.status.tools = detected;
            run.current_process = None;
            run.busy = false;
            run.task = None;
            run.status.clone()
        };
        if let Err(e) = self.inner.events.record(summary_event(&status)) {
            log::warn!("install event could not be stored: {}", e.message);
        }
        self.inner.announce(status);
    }

    /// Cancels the run: the running package manager is stopped (as far as it can be: one running
    /// with admin rights may not end, then no further package starts), pending ones are skipped.
    pub fn stop(&self) -> AppResult<InstallStatus> {
        let process = {
            let mut run = self.inner.run();
            if !run.busy {
                return Ok(run.status.clone());
            }
            // also while the plan is still made: the run then ends before its first package
            run.cancel = true;
            run.status.cancel_pending = run.current_process.is_some();
            skip_pending(&mut run.status, "übersprungen (Installation abgebrochen)");
            run.current_process
        };
        if let Some(id) = process {
            self.inner.processes.stop(id)?;
        }
        let status = self.status();
        self.inner.announce(status.clone());
        Ok(status)
    }

    /// The app is closing: stop the running package manager and the task, nothing more.
    pub fn shutdown(&self) {
        let (process, task) = {
            let mut run = self.inner.run();
            run.cancel = true;
            (run.current_process.take(), run.task.take())
        };
        if let Some(id) = process {
            let _ = self.inner.processes.stop(id);
        }
        if let Some(task) = task {
            task.abort();
        }
    }
}

fn skip_pending(status: &mut InstallStatus, message: &str) {
    for r in &mut status.results {
        if r.state == InstallStepState::Pending {
            r.state = InstallStepState::Skipped;
            r.message = Some(message.to_owned());
        }
    }
}

fn plan_for(
    platform: &Platform,
    statuses: &[ToolStatus],
    requested: Option<Vec<ToolId>>,
) -> InstallPlan {
    let requested: Vec<ToolId> = requested.unwrap_or_else(|| {
        ToolId::ALL
            .into_iter()
            .filter(|t| !statuses.iter().any(|s| s.id == *t && s.available))
            .collect()
    });
    build_plan(
        &platform.os,
        &locate_programs(platform),
        statuses,
        &requested,
    )
}

fn summary_event(status: &InstallStatus) -> NewEvent {
    let names = |state: InstallStepState| {
        status
            .results
            .iter()
            .filter(|r| r.state == state)
            .map(|r| tool_def(r.tool).name)
            .collect::<Vec<_>>()
            .join(", ")
    };
    let failures = status
        .results
        .iter()
        .filter(|r| r.state == InstallStepState::Failed)
        .map(|r| {
            format!(
                "{}: {}",
                tool_def(r.tool).name,
                r.message.as_deref().unwrap_or("fehlgeschlagen")
            )
        })
        .collect::<Vec<_>>()
        .join("; ");
    let ok = names(InstallStepState::Succeeded);
    let (severity, title) = match status.state {
        InstallRunState::Completed => (
            Severity::Success,
            format!("Installation abgeschlossen: {ok}"),
        ),
        InstallRunState::PartialFailure => (
            Severity::Warning,
            format!("Installation teilweise fehlgeschlagen (installiert: {ok})"),
        ),
        InstallRunState::Cancelled => (Severity::Warning, "Installation abgebrochen".to_owned()),
        _ => (
            Severity::Error,
            format!(
                "Installation fehlgeschlagen: {}",
                names(InstallStepState::Failed)
            ),
        ),
    };
    NewEvent {
        kind: "tool_install_finished",
        severity,
        title,
        detail: if failures.is_empty() {
            None
        } else {
            Some(cut(&failures))
        },
        source: PROCESS_TOOL.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::OutputStream;

    /// Absolute path on the host the test runs on (Windows needs a drive prefix for `is_absolute`).
    fn abs(unix: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(format!("C:{}", unix.replace('/', "\\")))
        } else {
            PathBuf::from(unix)
        }
    }

    fn abs_str(unix: &str) -> String {
        abs(unix).display().to_string()
    }

    fn found_all() -> FoundPrograms {
        FoundPrograms {
            brew: Some(abs("/opt/homebrew/bin/brew")),
            winget: Some(abs(
                "/Users/u/AppData/Local/Microsoft/WindowsApps/winget.exe",
            )),
            apt_get: Some(abs("/usr/bin/apt-get")),
            dnf: Some(abs("/usr/bin/dnf")),
            pacman: Some(abs("/usr/bin/pacman")),
            zypper: Some(abs("/usr/bin/zypper")),
            pkexec: Some(abs("/usr/bin/pkexec")),
            env: Some(abs("/usr/bin/env")),
        }
    }

    fn only(f: impl FnOnce(&mut FoundPrograms)) -> FoundPrograms {
        let mut found = FoundPrograms::default();
        f(&mut found);
        found
    }

    fn status(id: ToolId, available: bool) -> ToolStatus {
        ToolStatus {
            id,
            name: tool_def(id).name.to_owned(),
            available,
            executable_path: None,
            custom_path: None,
            version: None,
            error: None,
            checked_at: 0,
        }
    }

    fn line(text: &str) -> OutputLine {
        OutputLine {
            stream: OutputStream::Stderr,
            text: text.to_owned(),
        }
    }

    fn step(plan: &InstallPlan, tool: ToolId) -> &ToolInstallStep {
        plan.steps.iter().find(|s| s.tool == tool).unwrap()
    }

    #[test]
    fn macos_with_brew_installs_formulas_and_leaves_the_cask_to_the_terminal() {
        let found = only(|f| f.brew = Some("/opt/homebrew/bin/brew".into()));
        let plan = build_plan("macos", &found, &[], &ToolId::ALL);
        let manager = plan.manager.clone().unwrap();
        assert_eq!(manager.id, PackageManagerId::Homebrew);
        assert_eq!(manager.executable_path, "/opt/homebrew/bin/brew");
        assert_eq!(manager.elevation_tool, None);
        assert_eq!(
            plan.steps.iter().map(|s| s.tool).collect::<Vec<_>>(),
            ToolId::ALL
        );
        let tshark = step(&plan, ToolId::Tshark);
        assert_eq!(tshark.package_id, "wireshark");
        assert_eq!(tshark.display_command, "brew install wireshark");
        assert_eq!(tshark.eligibility, InstallEligibility::Direct);
        assert!(!tshark.requires_admin);
        assert!(tshark
            .post_install_note
            .as_deref()
            .unwrap()
            .contains("wireshark-chmodbpf"));
        let gui = step(&plan, ToolId::Wireshark);
        assert_eq!(gui.package_id, "wireshark-app");
        assert_eq!(gui.display_command, "brew install --cask wireshark-app");
        assert_eq!(gui.eligibility, InstallEligibility::ManualTerminal);
        assert!(gui.requires_admin);
        assert!(gui.reason.is_some());
        assert_eq!(
            step(&plan, ToolId::Nmap).eligibility,
            InstallEligibility::Direct
        );
        assert_eq!(step(&plan, ToolId::Iperf3).package_id, "iperf3");
        assert_eq!(
            plan.combined_command.as_deref(),
            Some("brew install wireshark nmap iperf3 && brew install --cask wireshark-app")
        );
        assert_eq!(
            plan.manual_command.as_deref(),
            Some("brew install --cask wireshark-app")
        );
        assert_eq!(plan.fallback_hint, None);
    }

    #[test]
    fn macos_without_brew_points_to_brew_sh_and_downloads() {
        let plan = build_plan("macos", &FoundPrograms::default(), &[], &[ToolId::Nmap]);
        assert_eq!(plan.manager, None);
        assert!(plan
            .fallback_hint
            .as_deref()
            .unwrap()
            .contains("https://brew.sh"));
        let nmap = step(&plan, ToolId::Nmap);
        assert_eq!(nmap.eligibility, InstallEligibility::ManualTerminal);
        assert_eq!(nmap.display_command, "Download: https://nmap.org/download");
        assert_eq!(plan.combined_command, None);
        assert_eq!(plan.manual_command, None);
    }

    #[test]
    fn windows_shares_the_wireshark_package_and_asks_for_uac() {
        let found = only(|f| f.winget = found_all().winget);
        let plan = build_plan("windows", &found, &[], &ToolId::ALL);
        assert_eq!(plan.manager.as_ref().unwrap().id, PackageManagerId::Winget);
        let tshark = step(&plan, ToolId::Tshark);
        let gui = step(&plan, ToolId::Wireshark);
        assert_eq!(tshark.package_id, "WiresharkFoundation.Wireshark");
        assert_eq!(gui.package_id, tshark.package_id);
        assert_eq!(tshark.eligibility, InstallEligibility::ElevatedPrompt);
        assert!(tshark.requires_admin);
        assert!(tshark
            .post_install_note
            .as_deref()
            .unwrap()
            .contains("Npcap"));
        let nmap = step(&plan, ToolId::Nmap);
        assert_eq!(nmap.package_id, "Insecure.Nmap");
        assert_eq!(nmap.eligibility, InstallEligibility::ElevatedPrompt);
        let iperf = step(&plan, ToolId::Iperf3);
        assert_eq!(iperf.package_id, "ar51an.iPerf3");
        assert_eq!(iperf.eligibility, InstallEligibility::Direct);
        assert!(!iperf.requires_admin);
        // the shared package is in the combined command once
        let combined = plan.combined_command.unwrap();
        assert_eq!(combined.lines().count(), 3);
        assert_eq!(combined.matches("WiresharkFoundation.Wireshark").count(), 1);
        assert!(combined
            .lines()
            .all(|l| l.starts_with("winget install --id ")));
        assert_eq!(plan.manual_command, None);
    }

    #[test]
    fn windows_without_winget_has_a_fallback() {
        let plan = build_plan("windows", &FoundPrograms::default(), &[], &[ToolId::Iperf3]);
        assert_eq!(plan.manager, None);
        assert!(plan.fallback_hint.unwrap().contains("winget"));
    }

    #[test]
    fn linux_package_names_per_manager() {
        let cases = [
            (
                PackageManagerId::Apt,
                ["tshark", "wireshark", "nmap", "iperf3"],
            ),
            (
                PackageManagerId::Dnf,
                ["wireshark-cli", "wireshark", "nmap", "iperf3"],
            ),
            (
                PackageManagerId::Pacman,
                ["wireshark-cli", "wireshark-qt", "nmap", "iperf3"],
            ),
            (
                PackageManagerId::Zypper,
                ["wireshark", "wireshark-ui-qt", "nmap", "iperf"],
            ),
        ];
        for (manager, names) in cases {
            let all = found_all();
            let found = FoundPrograms {
                pkexec: all.pkexec.clone(),
                env: all.env.clone(),
                apt_get: (manager == PackageManagerId::Apt).then(|| all.apt_get.clone().unwrap()),
                dnf: (manager == PackageManagerId::Dnf).then(|| all.dnf.clone().unwrap()),
                pacman: (manager == PackageManagerId::Pacman).then(|| all.pacman.clone().unwrap()),
                zypper: (manager == PackageManagerId::Zypper).then(|| all.zypper.clone().unwrap()),
                ..Default::default()
            };
            let plan = build_plan("linux", &found, &[], &ToolId::ALL);
            let info = plan.manager.clone().unwrap();
            assert_eq!(info.id, manager);
            assert_eq!(info.elevation_tool, Some(abs_str("/usr/bin/pkexec")));
            let got: Vec<&str> = [
                ToolId::Tshark,
                ToolId::Wireshark,
                ToolId::Nmap,
                ToolId::Iperf3,
            ]
            .iter()
            .map(|t| step(&plan, *t).package_id.as_str())
            .collect();
            assert_eq!(got, names, "{manager:?}");
            assert!(plan
                .steps
                .iter()
                .all(|s| s.eligibility == InstallEligibility::ElevatedPrompt && s.requires_admin));
            assert!(plan.combined_command.unwrap().starts_with("sudo "));
            assert_eq!(plan.manual_command, None);
        }
    }

    #[test]
    fn linux_prefers_apt_get_then_dnf_pacman_zypper() {
        let plan = build_plan("linux", &found_all(), &[], &[ToolId::Nmap]);
        assert_eq!(plan.manager.unwrap().id, PackageManagerId::Apt);
        let mut found = found_all();
        found.apt_get = None;
        found.dnf = None;
        let plan = build_plan("linux", &found, &[], &[ToolId::Nmap]);
        assert_eq!(plan.manager.unwrap().id, PackageManagerId::Pacman);
    }

    #[test]
    fn linux_without_pkexec_is_manual_with_sudo() {
        let mut found = found_all();
        found.pkexec = None;
        let plan = build_plan("linux", &found, &[], &[ToolId::Tshark, ToolId::Nmap]);
        assert_eq!(plan.manager.as_ref().unwrap().elevation_tool, None);
        assert!(plan
            .steps
            .iter()
            .all(|s| s.eligibility == InstallEligibility::ManualTerminal));
        assert_eq!(
            plan.manual_command.as_deref(),
            Some("sudo apt-get install -y tshark nmap")
        );
        assert_eq!(plan.combined_command, plan.manual_command);
        assert!(step(&plan, ToolId::Tshark)
            .post_install_note
            .as_deref()
            .unwrap()
            .contains("usermod -aG wireshark"));

        // apt needs `env` as well (DEBIAN_FRONTEND through pkexec)
        let mut found = found_all();
        found.env = None;
        let plan = build_plan("linux", &found, &[], &[ToolId::Nmap]);
        assert_eq!(
            step(&plan, ToolId::Nmap).eligibility,
            InstallEligibility::ManualTerminal
        );
        found.apt_get = None;
        let plan = build_plan("linux", &found, &[], &[ToolId::Nmap]);
        assert_eq!(
            step(&plan, ToolId::Nmap).eligibility,
            InstallEligibility::ElevatedPrompt
        );
    }

    #[test]
    fn linux_or_another_os_without_a_manager_has_only_hints() {
        let plan = build_plan("linux", &FoundPrograms::default(), &[], &[ToolId::Iperf3]);
        assert!(plan
            .fallback_hint
            .unwrap()
            .contains("apt-get, dnf, pacman, zypper"));
        let plan = build_plan("freebsd", &found_all(), &[], &[ToolId::Iperf3]);
        assert_eq!(plan.manager, None);
        assert!(plan.fallback_hint.is_some());
    }

    #[test]
    fn installed_tools_are_marked_and_left_out_of_the_commands() {
        let found = only(|f| f.brew = Some("/usr/local/bin/brew".into()));
        let statuses = [status(ToolId::Nmap, true), status(ToolId::Iperf3, false)];
        let plan = build_plan(
            "macos",
            &found,
            &statuses,
            &[ToolId::Iperf3, ToolId::Nmap, ToolId::Nmap],
        );
        assert_eq!(plan.steps.len(), 2);
        assert_eq!(plan.steps[0].tool, ToolId::Nmap);
        assert!(plan.steps[0].already_installed);
        assert!(!plan.steps[1].already_installed);
        assert_eq!(
            plan.combined_command.as_deref(),
            Some("brew install iperf3")
        );
        assert_eq!(build_plan("macos", &found, &[], &[]).steps.len(), 0);
    }

    #[test]
    fn plan_without_a_request_takes_every_missing_tool() {
        let platform = Platform {
            os: "macos".into(),
            dirs: vec![],
            manager_dirs: vec![],
        };
        let statuses = [
            status(ToolId::Tshark, true),
            status(ToolId::Wireshark, false),
            status(ToolId::Nmap, false),
            status(ToolId::Iperf3, true),
        ];
        let plan = plan_for(&platform, &statuses, None);
        assert_eq!(
            plan.steps.iter().map(|s| s.tool).collect::<Vec<_>>(),
            [ToolId::Wireshark, ToolId::Nmap]
        );
        assert!(plan_for(&platform, &statuses, Some(vec![]))
            .steps
            .is_empty());
    }

    #[test]
    fn process_specs_are_exact_argument_lists() {
        let found = found_all();
        let spec = |m, t| process_spec(m, &found, package(m, t), "x".into());
        let brew = spec(PackageManagerId::Homebrew, ToolId::Nmap).unwrap();
        assert_eq!(brew.program, abs("/opt/homebrew/bin/brew"));
        assert_eq!(brew.args, ["install", "nmap"]);
        assert!(brew.env.contains(&("NONINTERACTIVE".into(), "1".into())));
        assert!(brew
            .env
            .contains(&("HOMEBREW_NO_AUTO_UPDATE".into(), "1".into())));
        assert_eq!(spec(PackageManagerId::Homebrew, ToolId::Wireshark), None);

        let winget = spec(PackageManagerId::Winget, ToolId::Wireshark).unwrap();
        assert_eq!(
            winget.args,
            [
                "install",
                "--id",
                "WiresharkFoundation.Wireshark",
                "--exact",
                "--source",
                "winget",
                "--accept-package-agreements",
                "--accept-source-agreements",
                "--disable-interactivity"
            ]
        );

        let apt = spec(PackageManagerId::Apt, ToolId::Tshark).unwrap();
        assert_eq!(apt.program, abs("/usr/bin/pkexec"));
        assert_eq!(
            apt.args,
            [
                abs_str("/usr/bin/env"),
                "DEBIAN_FRONTEND=noninteractive".into(),
                abs_str("/usr/bin/apt-get"),
                "install".into(),
                "-y".into(),
                "-q".into(),
                "-o".into(),
                "DPkg::Lock::Timeout=120".into(),
                "-o".into(),
                "Dpkg::Options::=--force-confdef".into(),
                "-o".into(),
                "Dpkg::Options::=--force-confold".into(),
                "tshark".into()
            ]
        );
        assert!(apt.env.is_empty());
        assert_eq!(
            spec(PackageManagerId::Dnf, ToolId::Tshark).unwrap().args,
            [
                abs_str("/usr/bin/dnf"),
                "install".into(),
                "-y".into(),
                "wireshark-cli".into()
            ]
        );
        assert_eq!(
            spec(PackageManagerId::Pacman, ToolId::Wireshark)
                .unwrap()
                .args,
            [
                abs_str("/usr/bin/pacman"),
                "-S".into(),
                "--needed".into(),
                "--noconfirm".into(),
                "wireshark-qt".into()
            ]
        );
        assert_eq!(
            spec(PackageManagerId::Zypper, ToolId::Iperf3).unwrap().args,
            [
                abs_str("/usr/bin/zypper"),
                "--non-interactive".into(),
                "install".into(),
                "iperf".into()
            ]
        );
        // without pkexec nothing runs on Linux
        let no_pkexec = FoundPrograms {
            pkexec: None,
            ..found_all()
        };
        assert_eq!(
            process_spec(
                PackageManagerId::Dnf,
                &no_pkexec,
                package(PackageManagerId::Dnf, ToolId::Nmap),
                "x".into()
            ),
            None
        );
    }

    #[test]
    fn no_spec_contains_a_shell_or_a_foreign_argument() {
        let found = found_all();
        let shells = [
            "sh",
            "bash",
            "zsh",
            "dash",
            "cmd",
            "cmd.exe",
            "powershell",
            "pwsh",
        ];
        let managers = [
            PackageManagerId::Homebrew,
            PackageManagerId::Winget,
            PackageManagerId::Apt,
            PackageManagerId::Dnf,
            PackageManagerId::Pacman,
            PackageManagerId::Zypper,
        ];
        let paths: Vec<String> = [
            &found.brew,
            &found.winget,
            &found.apt_get,
            &found.dnf,
            &found.pacman,
            &found.zypper,
            &found.pkexec,
            &found.env,
        ]
        .iter()
        .filter_map(|p| p.as_ref().map(|p| p.display().to_string()))
        .collect();
        for manager in managers {
            for tool in ToolId::ALL {
                let Some(spec) = process_spec(manager, &found, package(manager, tool), "x".into())
                else {
                    continue;
                };
                assert!(spec.no_restart);
                assert_eq!(spec.tool, PROCESS_TOOL);
                let program = spec
                    .program
                    .file_name()
                    .unwrap()
                    .to_string_lossy()
                    .to_lowercase();
                assert!(!shells.contains(&program.as_str()), "{program}");
                for arg in &spec.args {
                    assert!(!arg.contains('\0'));
                    assert!(!arg.contains(char::is_whitespace), "{arg}");
                    assert!(!arg.contains([';', '|', '&', '$', '`', '<', '>']), "{arg}");
                    assert!(arg != "-c" && arg != "/C" && arg != "/c", "{arg}");
                    let base = Path::new(arg)
                        .file_name()
                        .map(|f| f.to_string_lossy().to_lowercase())
                        .unwrap_or_default();
                    assert!(!shells.contains(&base.as_str()), "{arg}");
                    if arg.starts_with('/') || arg.contains('\\') {
                        assert!(paths.contains(arg), "{arg} is not a found program");
                    }
                }
            }
        }
    }

    #[test]
    fn explains_exit_codes() {
        let w = PackageManagerId::Winget;
        assert_eq!(interpret_exit(w, 0, &[]), (true, None));
        assert!(interpret_exit(w, winget_code::UPDATE_NOT_APPLICABLE, &[]).0);
        assert!(interpret_exit(w, -1_978_335_135, &[]).0); // PACKAGE_ALREADY_INSTALLED
        let (ok, reboot) = interpret_exit(w, winget_code::REBOOT_REQUIRED_TO_FINISH, &[]);
        assert!(ok && reboot.unwrap().contains("Neustart"));
        let (ok, cancelled) = interpret_exit(w, -1_978_334_964, &[]);
        assert!(!ok && cancelled.unwrap().contains("abgebrochen"));
        let (ok, other) = interpret_exit(w, 0x8A15_0001_u32 as i32, &[]);
        assert!(!ok);
        assert_eq!(
            other.as_deref(),
            Some("winget endete mit Code 0x8A150001 (Erklärung: winget error 0x8A150001)")
        );

        let apt = PackageManagerId::Apt;
        assert!(interpret_exit(apt, 126, &[])
            .1
            .unwrap()
            .contains("abgebrochen"));
        assert!(interpret_exit(apt, 127, &[]).1.unwrap().contains("Polkit"));
        let output = [
            line("Reading package lists..."),
            line("E: Unable to locate package iperf3"),
            line(""),
        ];
        let (ok, message) = interpret_exit(apt, 100, &output);
        assert!(!ok);
        assert_eq!(
            message.as_deref(),
            Some(
                "apt-get endete mit Code 100: E: Unable to locate package iperf3 – Paketlisten \
                 veraltet? Im Terminal: sudo apt-get update"
            )
        );
        let pacman = interpret_exit(
            PackageManagerId::Pacman,
            1,
            &[line("error: target not found: wireshark-qt")],
        );
        assert!(pacman.1.unwrap().contains("pacman -Syu"));
        // brew has no pkexec codes
        let brew = interpret_exit(PackageManagerId::Homebrew, 126, &[line("Error: no bottle")]);
        assert_eq!(
            brew.1.as_deref(),
            Some("Homebrew endete mit Code 126: Error: no bottle")
        );
        assert_eq!(cut(&"ä".repeat(400)).chars().count(), 151);
    }

    #[test]
    fn end_state_from_the_results() {
        let r = |state| InstallToolResult {
            tool: ToolId::Nmap,
            package_id: "nmap".into(),
            state,
            process_id: None,
            exit_code: None,
            message: None,
        };
        use InstallStepState::*;
        let results = [r(Succeeded), r(Failed), r(Skipped), r(Succeeded)];
        assert_eq!(
            final_state(&results, &[0, 3], false),
            InstallRunState::Completed
        );
        assert_eq!(
            final_state(&results, &[0, 1], false),
            InstallRunState::PartialFailure
        );
        assert_eq!(final_state(&results, &[1], false), InstallRunState::Failed);
        assert_eq!(
            final_state(&results, &[0], true),
            InstallRunState::Cancelled
        );
    }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use crate::services::storage_service::Storage;
        use crate::services::testing::Recorder;
        use std::os::unix::fs::PermissionsExt;

        fn script(path: &Path, body: &str) {
            std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        struct Env {
            installer: ToolInstallerService,
            processes: ProcessManager,
            recorder: Arc<Recorder>,
            tools_dir: tempfile::TempDir,
            _manager_dir: tempfile::TempDir,
            log: PathBuf,
        }

        /// A fake `brew` (on a "macos" platform): `install <name>` logs, then runs the case
        /// for the name given in `cases` (shell code with `$TOOLS` = the tool folder).
        fn env(cases: &str) -> Env {
            let tools_dir = tempfile::tempdir().unwrap();
            let manager_dir = tempfile::tempdir().unwrap();
            let log = manager_dir.path().join("log");
            script(
                &manager_dir.path().join("brew"),
                &format!(
                    "TOOLS='{tools}'\nLOG='{log}'\n\
                     echo \"start $2 $NONINTERACTIVE $HOMEBREW_NO_AUTO_UPDATE\" >> \"$LOG\"\n\
                     case \"$2\" in\n{cases}\nesac\n\
                     code=$?\necho \"end $2\" >> \"$LOG\"\nexit $code",
                    tools = tools_dir.path().display(),
                    log = log.display(),
                ),
            );
            let recorder = Arc::new(Recorder::default());
            let storage = Arc::new(Storage::open_in_memory().unwrap());
            let processes = ProcessManager::new(recorder.clone());
            let events = EventLog::new(storage.clone(), recorder.clone());
            let tools = ToolService::new(storage, processes.clone(), events.clone());
            let platform = Platform {
                os: "macos".into(),
                dirs: vec![tools_dir.path().to_path_buf()],
                manager_dirs: vec![manager_dir.path().to_path_buf()],
            };
            let installer = ToolInstallerService::with_platform(
                tools,
                processes.clone(),
                events,
                recorder.clone(),
                Some(platform),
            );
            Env {
                installer,
                processes,
                recorder,
                tools_dir,
                _manager_dir: manager_dir,
                log,
            }
        }

        /// Shell code that creates a fake tool printing a version.
        fn make_tool(name: &str, version_line: &str) -> String {
            format!(
                "printf '#!/bin/sh\\necho \"{version_line}\"\\n' > \"$TOOLS/{name}\"; \
                 chmod 755 \"$TOOLS/{name}\""
            )
        }

        async fn ended(installer: &ToolInstallerService) -> InstallStatus {
            let mut rx = installer.subscribe();
            let status = rx
                .wait_for(|s| s.ended_at.is_some() && s.run_id > 0)
                .await
                .unwrap()
                .clone();
            status
        }

        fn install_events(recorder: &Recorder) -> Vec<InstallStatus> {
            recorder
                .module_events
                .lock()
                .unwrap()
                .iter()
                .filter(|(name, _)| *name == EVENT_INSTALL)
                .map(|(_, v)| serde_json::from_value(v.clone()).unwrap())
                .collect()
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn installs_several_tools_one_after_another_and_detects_them() {
            let cases = format!(
                "nmap) {} ;;\niperf3) {} ;;",
                make_tool("nmap", "Nmap version 7.98 ( https://nmap.org )"),
                make_tool("iperf3", "iperf 3.17.1 (cJSON 1.7.15)")
            );
            let e = env(&cases);
            let plan = e.installer.plan(None).await.unwrap();
            assert_eq!(plan.steps.len(), 4);
            assert_eq!(plan.manager.unwrap().id, PackageManagerId::Homebrew);

            let started = e
                .installer
                .start(vec![ToolId::Nmap, ToolId::Iperf3], true)
                .await
                .unwrap();
            assert_eq!(started.state, InstallRunState::Running);
            assert_eq!(started.run_id, 1);
            let done = ended(&e.installer).await;
            assert_eq!(done.state, InstallRunState::Completed);
            assert!(done
                .results
                .iter()
                .all(|r| r.state == InstallStepState::Succeeded && r.exit_code == Some(0)));
            let available: Vec<ToolId> = done
                .tools
                .iter()
                .filter(|t| t.available)
                .map(|t| t.id)
                .collect();
            assert_eq!(available, [ToolId::Nmap, ToolId::Iperf3]);
            assert_eq!(e.installer.status(), done);

            // sequential, with the fixed environment
            let log = std::fs::read_to_string(&e.log).unwrap();
            assert_eq!(
                log.lines().collect::<Vec<_>>(),
                [
                    "start nmap 1 1",
                    "end nmap",
                    "start iperf3 1 1",
                    "end iperf3"
                ]
            );
            // process panel: labelled installer processes that cannot be restarted
            let processes = e.processes.list();
            assert_eq!(processes.len(), 4); // 2 installs + 2 version probes
            let install = processes.iter().find(|p| p.tool == PROCESS_TOOL).unwrap();
            assert!(install.label.starts_with("Installation: "));
            assert_eq!(
                e.processes.restart(install.id).await.unwrap_err().code,
                ErrorCode::InvalidInput
            );

            let events = install_events(&e.recorder);
            assert!(events.len() >= 4);
            assert_eq!(events.first().unwrap().state, InstallRunState::Running);
            assert_eq!(events.last().unwrap(), &done);
            assert!(events
                .iter()
                .any(|s| s.current_tool == Some(ToolId::Iperf3)));
            let feed = e.recorder.events.lock().unwrap();
            let finished: Vec<_> = feed
                .iter()
                .filter(|ev| ev.kind == "tool_install_finished")
                .collect();
            assert_eq!(finished.len(), 1);
            assert_eq!(finished[0].severity, Severity::Success);
            assert_eq!(
                finished[0].title,
                "Installation abgeschlossen: Nmap, iPerf3"
            );
            assert!(feed.iter().any(|ev| ev.title == "Nmap 7.98 erkannt"));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn one_failing_package_is_a_partial_failure() {
            let cases = format!(
                "nmap) {} ;;\niperf3) echo 'Error: iperf3: no bottle available' >&2; false ;;",
                make_tool("nmap", "Nmap version 7.98")
            );
            let e = env(&cases);
            e.installer
                .start(vec![ToolId::Iperf3, ToolId::Nmap], true)
                .await
                .unwrap();
            let done = ended(&e.installer).await;
            assert_eq!(done.state, InstallRunState::PartialFailure);
            let nmap = &done.results[0];
            assert_eq!(
                (nmap.tool, nmap.state),
                (ToolId::Nmap, InstallStepState::Succeeded)
            );
            let iperf = &done.results[1];
            assert_eq!(iperf.state, InstallStepState::Failed);
            assert_eq!(iperf.exit_code, Some(1));
            assert_eq!(
                iperf.message.as_deref(),
                Some("Homebrew endete mit Code 1: Error: iperf3: no bottle available")
            );
            assert!(done
                .tools
                .iter()
                .any(|t| t.id == ToolId::Nmap && t.available));
            assert!(done
                .tools
                .iter()
                .any(|t| t.id == ToolId::Iperf3 && !t.available));
            let feed = e.recorder.events.lock().unwrap();
            let finished = feed
                .iter()
                .find(|ev| ev.kind == "tool_install_finished")
                .unwrap();
            assert_eq!(finished.severity, Severity::Warning);
            assert!(finished.detail.as_deref().unwrap().contains("no bottle"));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn success_without_the_tool_appearing_says_so() {
            let e = env("nmap) true ;;");
            e.installer.start(vec![ToolId::Nmap], true).await.unwrap();
            let done = ended(&e.installer).await;
            assert_eq!(done.state, InstallRunState::Completed);
            assert!(done.results[0]
                .message
                .as_deref()
                .unwrap()
                .contains("nicht gefunden"));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn refuses_unconfirmed_empty_parallel_and_manual_only_runs() {
            let e = env("nmap) exec sleep 600 ;;");
            let code = |r: AppResult<InstallStatus>| r.unwrap_err().code;
            assert_eq!(
                code(e.installer.start(vec![ToolId::Nmap], false).await),
                ErrorCode::InvalidInput
            );
            assert_eq!(
                code(e.installer.start(vec![], true).await),
                ErrorCode::InvalidInput
            );
            // the GUI cask is terminal only
            let manual = e.installer.start(vec![ToolId::Wireshark], true).await;
            let manual = manual.unwrap_err();
            assert_eq!(manual.code, ErrorCode::Unsupported);
            assert!(manual.message.contains("brew install --cask wireshark-app"));
            // a refused start leaves nothing busy
            assert_eq!(e.installer.status().state, InstallRunState::Idle);

            e.installer.start(vec![ToolId::Nmap], true).await.unwrap();
            assert_eq!(
                code(e.installer.start(vec![ToolId::Iperf3], true).await),
                ErrorCode::InvalidInput
            );
            e.installer.stop().unwrap();
            assert_eq!(ended(&e.installer).await.state, InstallRunState::Cancelled);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn an_unknown_os_has_nothing_to_run() {
            let e = env("");
            let platform = Platform {
                os: "plan9".into(),
                dirs: vec![e.tools_dir.path().to_path_buf()],
                manager_dirs: vec![],
            };
            let installer = ToolInstallerService::with_platform(
                e.installer.inner.tools.clone(),
                e.processes.clone(),
                e.installer.inner.events.clone(),
                e.recorder.clone(),
                Some(platform),
            );
            let error = installer.start(vec![ToolId::Nmap], true).await.unwrap_err();
            assert_eq!(error.code, ErrorCode::Unsupported);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn stop_ends_the_running_installer_and_skips_the_rest() {
            let cases = "nmap) exec sleep 600 ;;\niperf3) true ;;";
            let e = env(cases);
            e.installer
                .start(vec![ToolId::Nmap, ToolId::Iperf3], true)
                .await
                .unwrap();
            let mut rx = e.installer.subscribe();
            let running = rx
                .wait_for(|s| {
                    s.results
                        .first()
                        .is_some_and(|r| r.state == InstallStepState::Running)
                })
                .await
                .unwrap()
                .clone();
            let process = running.results[0].process_id.unwrap();

            let stopping = e.installer.stop().unwrap();
            assert!(stopping.cancel_pending);
            assert_eq!(stopping.results[1].state, InstallStepState::Skipped);

            let done = ended(&e.installer).await;
            assert_eq!(done.state, InstallRunState::Cancelled);
            assert!(!done.cancel_pending);
            assert_eq!(done.results[0].state, InstallStepState::Failed);
            assert_eq!(done.results[0].message.as_deref(), Some("abgebrochen"));
            assert_eq!(done.results[1].state, InstallStepState::Skipped);
            assert_eq!(
                e.processes.get(process).unwrap().state,
                ProcessState::Stopped
            );
            // iperf3 never started (the log may not exist: nmap can be stopped before its first line)
            let log = std::fs::read_to_string(&e.log).unwrap_or_default();
            assert!(!log.contains("iperf3"));
            let title = e
                .recorder
                .events
                .lock()
                .unwrap()
                .iter()
                .find(|ev| ev.kind == "tool_install_finished")
                .map(|ev| ev.title.clone());
            assert_eq!(title.as_deref(), Some("Installation abgebrochen"));

            // a new run is possible afterwards and gets the next id
            let again = e.installer.start(vec![ToolId::Iperf3], true).await.unwrap();
            assert_eq!(again.run_id, 2);
            let done = ended(&e.installer).await;
            assert_eq!(done.run_id, 2);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn stopping_in_the_process_panel_cancels_the_run() {
            let e = env("nmap) exec sleep 600 ;;\niperf3) true ;;");
            e.installer
                .start(vec![ToolId::Nmap, ToolId::Iperf3], true)
                .await
                .unwrap();
            let mut rx = e.installer.subscribe();
            let running = rx
                .wait_for(|s| s.results.first().is_some_and(|r| r.process_id.is_some()))
                .await
                .unwrap()
                .clone();
            e.processes
                .stop(running.results[0].process_id.unwrap())
                .unwrap();
            let done = ended(&e.installer).await;
            assert_eq!(done.state, InstallRunState::Cancelled);
            assert_eq!(done.results[1].state, InstallStepState::Skipped);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn shutdown_stops_the_running_installer() {
            let e = env("nmap) exec sleep 600 ;;");
            e.installer.start(vec![ToolId::Nmap], true).await.unwrap();
            let mut rx = e.installer.subscribe();
            let running = rx
                .wait_for(|s| s.results.first().is_some_and(|r| r.process_id.is_some()))
                .await
                .unwrap()
                .clone();
            let id = running.results[0].process_id.unwrap();
            e.installer.shutdown();
            let info = e.processes.wait(id).await.unwrap();
            assert_eq!(info.state, ProcessState::Stopped);
        }

        #[test]
        fn locates_package_managers_in_the_given_folders() {
            let first = tempfile::tempdir().unwrap();
            let usual = tempfile::tempdir().unwrap();
            for name in ["brew", "dnf", "pkexec"] {
                script(&usual.path().join(name), "true");
            }
            // not executable: not taken
            std::fs::write(first.path().join("dnf"), "x").unwrap();
            script(&first.path().join("pacman"), "true");
            let platform = |os: &str| Platform {
                os: os.into(),
                dirs: vec![first.path().to_path_buf(), PathBuf::from("relative")],
                manager_dirs: vec![usual.path().to_path_buf()],
            };
            let mac = locate_programs(&platform("macos"));
            assert_eq!(mac.brew, Some(usual.path().join("brew")));
            assert_eq!(mac.dnf, None);
            let linux = locate_programs(&platform("linux"));
            assert_eq!(linux.brew, None);
            assert_eq!(linux.dnf, Some(usual.path().join("dnf")));
            assert_eq!(linux.pacman, Some(first.path().join("pacman")));
            assert_eq!(linux.pkexec, Some(usual.path().join("pkexec")));
            assert!(linux
                .env
                .as_ref()
                .is_some_and(|p| ENV_PATHS.contains(&p.to_str().unwrap())));
            assert_eq!(
                manager_of("linux", &linux).map(|(id, _)| id),
                Some(PackageManagerId::Dnf)
            );
            assert_eq!(
                locate_programs(&platform("plan9")),
                FoundPrograms::default()
            );
        }
    }
}
