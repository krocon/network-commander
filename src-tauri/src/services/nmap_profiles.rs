//! Scan profiles: the seven built in ones (in code, read only) and the user's (SQLite
//! `scan_profiles`, migration 3), their JSON export and import, and the import of Zenmap's
//! `scan_profile.usp`. An imported command line is never kept or run: it is translated flag by flag
//! into [`ProfileOptions`]; what is not understood is left out and reported.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::now_ms;
use crate::models::scanner::{
    ProfileDraft, ProfileOptions, ScanProfile, ScanRequest, ScanType, TimingTemplate,
};
use crate::services::nmap_service;
use crate::services::storage_service::Storage;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const EXPORT_FORMAT: &str = "network-commander-scan-profiles";
pub const MAX_PROFILES: usize = 500;
pub const MAX_IMPORT_BYTES: usize = 1024 * 1024;

const COMMON_PORTS: &str =
    "21-23,25,53,80,110,111,135,139,143,443,445,993,995,1723,3306,3389,5900,8080";
const UDP_PORTS: &str = "U:53,67-69,123,137-138,161-162,500,514,520,1900,4500,5353";

fn options(scan_type: ScanType) -> ProfileOptions {
    ProfileOptions {
        scan_type,
        port_range: None,
        service_detection: false,
        os_detection: false,
        timing: TimingTemplate::T3,
        max_parallelism: None,
        host_timeout_secs: None,
        excluded_ports: None,
        scripts: Vec::new(),
        script_args: BTreeMap::new(),
        traceroute: false,
    }
}

fn builtin(slug: &str, name: &str, description: &str, options: ProfileOptions) -> ScanProfile {
    ScanProfile {
        id: format!("builtin:{slug}"),
        name: name.into(),
        description: description.into(),
        builtin: true,
        options,
        created_at: 0,
        updated_at: 0,
    }
}

/// The seven profiles of the specification.
pub fn builtins() -> Vec<ScanProfile> {
    vec![
        builtin(
            "quick",
            "Quick Scan",
            "Die gängigsten TCP-Ports per Connect-Scan, ohne Rechte.",
            ProfileOptions {
                port_range: Some(COMMON_PORTS.into()),
                ..options(ScanType::TcpConnect)
            },
        ),
        builtin(
            "full-tcp",
            "Full TCP Scan",
            "Alle 65 535 TCP-Ports mit Diensterkennung; dauert lange.",
            ProfileOptions {
                port_range: Some("1-65535".into()),
                service_detection: true,
                ..options(ScanType::TcpConnect)
            },
        ),
        builtin(
            "udp",
            "UDP Scan",
            "Wichtige UDP-Dienste (DNS, DHCP, NTP, SNMP, SSDP …); braucht Rechte, störend.",
            ProfileOptions {
                port_range: Some(UDP_PORTS.into()),
                ..options(ScanType::Udp)
            },
        ),
        builtin(
            "services",
            "Service Discovery",
            "Top-1000-Ports mit Dienst- und Versionserkennung (-sV).",
            ProfileOptions {
                service_detection: true,
                ..options(ScanType::TcpConnect)
            },
        ),
        builtin(
            "os",
            "OS Detection",
            "SYN-Scan mit Betriebssystemerkennung (-O); braucht Rechte.",
            ProfileOptions {
                os_detection: true,
                ..options(ScanType::TcpSyn)
            },
        ),
        builtin(
            "discovery",
            "Network Discovery",
            "Welche Geräte antworten – ohne Portscan (-sn).",
            options(ScanType::Discovery),
        ),
        builtin(
            "audit",
            "Security Audit",
            "Diensterkennung plus NSE-Kategorie „vuln“: prüft bekannte Schwachstellen; störend.",
            ProfileOptions {
                service_detection: true,
                scripts: vec!["vuln".into()],
                ..options(ScanType::TcpConnect)
            },
        ),
    ]
}

/// Checks the options as a request would be checked (with a placeholder target).
pub fn check_options(options: &ProfileOptions) -> AppResult<()> {
    let request = ScanRequest {
        label: None,
        targets: vec!["127.0.0.1".into()],
        scan_type: options.scan_type,
        port_range: options.port_range.clone(),
        service_detection: options.service_detection,
        os_detection: options.os_detection,
        timing: options.timing,
        max_parallelism: options.max_parallelism,
        host_timeout_secs: options.host_timeout_secs,
        excluded_hosts: Vec::new(),
        excluded_ports: options.excluded_ports.clone(),
        scripts: options.scripts.clone(),
        script_args: options.script_args.clone(),
        traceroute: options.traceroute,
        authorized_confirmed: true,
        intrusive_confirmed: true,
    };
    nmap_service::build_args(&request).map(|_| ())
}

fn check_name(name: &str) -> AppResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(AppError::invalid(
            "der Profilname braucht 1 bis 80 Zeichen ohne Steuerzeichen",
        ));
    }
    Ok(name.to_owned())
}

fn check_description(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .take(500)
        .collect()
}

fn user_row_id(id: &str) -> AppResult<i64> {
    id.strip_prefix("user:")
        .and_then(|n| n.parse().ok())
        .ok_or_else(|| {
            AppError::invalid("eingebaute Profile lassen sich nicht ändern, nur duplizieren")
        })
}

fn row(row: &rusqlite::Row) -> rusqlite::Result<ScanProfile> {
    let options: String = row.get(3)?;
    Ok(ScanProfile {
        id: format!("user:{}", row.get::<_, i64>(0)?),
        name: row.get(1)?,
        description: row.get(2)?,
        builtin: false,
        options: serde_json::from_str(&options)
            .unwrap_or_else(|_| self::options(ScanType::TcpConnect)),
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

impl Storage {
    /// Built in profiles first, then the user's by name.
    pub fn list_profiles(&self) -> AppResult<Vec<ScanProfile>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, name, description, options_json, created_at, updated_at \
             FROM scan_profiles ORDER BY name COLLATE NOCASE, id",
        )?;
        let users = stmt.query_map([], row)?.collect::<Result<Vec<_>, _>>()?;
        Ok(builtins().into_iter().chain(users).collect())
    }

    pub fn profile(&self, id: &str) -> AppResult<ScanProfile> {
        if let Some(found) = builtins().into_iter().find(|p| p.id == id) {
            return Ok(found);
        }
        let row_id = user_row_id(id)?;
        self.conn()
            .query_row(
                "SELECT id, name, description, options_json, created_at, updated_at \
                 FROM scan_profiles WHERE id = ?1",
                [row_id],
                row,
            )
            .optional()?
            .ok_or_else(|| AppError::new(ErrorCode::NotFound, format!("Profil {id} unbekannt")))
    }

    /// Creates (`id` = `None`) or replaces a profile of the user.
    pub fn save_profile(&self, draft: &ProfileDraft) -> AppResult<ScanProfile> {
        let name = check_name(&draft.name)?;
        let description = check_description(&draft.description);
        check_options(&draft.options)?;
        let options =
            serde_json::to_string(&draft.options).map_err(|e| AppError::invalid(e.to_string()))?;
        let now = now_ms();
        let id = match &draft.id {
            Some(id) => {
                let row_id = user_row_id(id)?;
                let changed = self.conn().execute(
                    "UPDATE scan_profiles SET name = ?2, description = ?3, options_json = ?4, \
                     updated_at = ?5 WHERE id = ?1",
                    params![row_id, name, description, options, now],
                )?;
                if changed == 0 {
                    return Err(AppError::new(
                        ErrorCode::NotFound,
                        format!("Profil {id} unbekannt"),
                    ));
                }
                id.clone()
            }
            None => {
                let conn = self.conn();
                let count: i64 =
                    conn.query_row("SELECT COUNT(*) FROM scan_profiles", [], |r| r.get(0))?;
                if count as usize >= MAX_PROFILES {
                    return Err(AppError::invalid(format!(
                        "höchstens {MAX_PROFILES} eigene Profile"
                    )));
                }
                conn.execute(
                    "INSERT INTO scan_profiles (name, description, options_json, builtin, \
                     created_at, updated_at) VALUES (?1, ?2, ?3, 0, ?4, ?4)",
                    params![name, description, options, now],
                )?;
                format!("user:{}", conn.last_insert_rowid())
            }
        };
        self.profile(&id)
    }

    pub fn delete_profile(&self, id: &str) -> AppResult<()> {
        let row_id = user_row_id(id)?;
        self.conn()
            .execute("DELETE FROM scan_profiles WHERE id = ?1", [row_id])?;
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
struct ExportFile {
    format: String,
    version: u32,
    profiles: Vec<ExportProfile>,
}

#[derive(Serialize, Deserialize)]
struct ExportProfile {
    name: String,
    #[serde(default)]
    description: String,
    options: ProfileOptions,
}

/// Profiles as a JSON file.
pub fn export_json(profiles: &[ScanProfile]) -> String {
    let file = ExportFile {
        format: EXPORT_FORMAT.into(),
        version: 1,
        profiles: profiles
            .iter()
            .map(|p| ExportProfile {
                name: p.name.clone(),
                description: p.description.clone(),
                options: p.options.clone(),
            })
            .collect(),
    };
    serde_json::to_string_pretty(&file).unwrap_or_default()
}

/// Drafts from an import file: our JSON or Zenmap's `.usp`. Every draft is checked.
pub fn parse_import(text: &str) -> AppResult<(Vec<ProfileDraft>, Vec<String>)> {
    if text.len() > MAX_IMPORT_BYTES {
        return Err(AppError::invalid("die Datei ist zu groß"));
    }
    let mut warnings = Vec::new();
    let candidates: Vec<(String, String, ProfileOptions)> = if text.trim_start().starts_with('{') {
        let file: ExportFile = serde_json::from_str(text)
            .map_err(|e| AppError::invalid(format!("keine Profil-Datei: {e}")))?;
        if file.format != EXPORT_FORMAT {
            return Err(AppError::invalid("unbekanntes Dateiformat"));
        }
        file.profiles
            .into_iter()
            .map(|p| (p.name, p.description, p.options))
            .collect()
    } else {
        parse_usp(text, &mut warnings)
    };
    let mut drafts = Vec::new();
    for (name, description, options) in candidates.into_iter().take(MAX_PROFILES) {
        match check_name(&name).and_then(|n| check_options(&options).map(|_| n)) {
            Ok(name) => drafts.push(ProfileDraft {
                id: None,
                name,
                description: check_description(&description),
                options,
            }),
            Err(e) => warnings.push(format!("„{name}“ übersprungen: {}", e.message)),
        }
    }
    if drafts.is_empty() && warnings.is_empty() {
        warnings.push("Die Datei enthält keine Profile".into());
    }
    Ok((drafts, warnings))
}

/// Zenmap's INI: `[name]`, `command = nmap …`, `description = …`.
pub fn parse_usp(text: &str, warnings: &mut Vec<String>) -> Vec<(String, String, ProfileOptions)> {
    let mut out = Vec::new();
    let mut current: Option<(String, String, String)> = None;
    let flush = |entry: Option<(String, String, String)>,
                 out: &mut Vec<(String, String, ProfileOptions)>,
                 warnings: &mut Vec<String>| {
        if let Some((name, command, description)) = entry {
            let mut own = Vec::new();
            let options = translate_command(&command, &mut own);
            for w in own {
                warnings.push(format!("{name}: {w}"));
            }
            out.push((name, description, options));
        }
    };
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            flush(current.take(), &mut out, warnings);
            current = Some((
                line[1..line.len() - 1].trim().to_owned(),
                String::new(),
                String::new(),
            ));
        } else if let (Some((key, value)), Some(entry)) = (line.split_once('='), current.as_mut()) {
            match key.trim() {
                "command" => entry.1 = value.trim().to_owned(),
                "description" => entry.2 = value.trim().to_owned(),
                _ => {}
            }
        }
    }
    flush(current, &mut out, warnings);
    out
}

/// Translates a Zenmap command line into options, flag by flag. Unknown or dangerous flags (output
/// files, input lists, data folders, script paths …) are left out and named.
pub fn translate_command(command: &str, warnings: &mut Vec<String>) -> ProfileOptions {
    let mut o = options(ScanType::TcpConnect);
    let mut words = command.split_whitespace().peekable();
    if words
        .peek()
        .is_some_and(|w| w.ends_with("nmap") || w.ends_with("nmap.exe"))
    {
        words.next();
    }
    let seconds = |value: &str| -> Option<u32> {
        let (num, factor) = if let Some(n) = value.strip_suffix("ms") {
            (n, 0)
        } else if let Some(n) = value.strip_suffix('s') {
            (n, 1)
        } else if let Some(n) = value.strip_suffix('m') {
            (n, 60)
        } else if let Some(n) = value.strip_suffix('h') {
            (n, 3600)
        } else {
            (value, 1)
        };
        num.parse::<u32>().ok().map(|n| (n * factor).max(1))
    };
    while let Some(word) = words.next() {
        let (flag, inline) = match word.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f, Some(v.to_owned())),
            _ => (word, None),
        };
        let value = |words: &mut std::iter::Peekable<std::str::SplitWhitespace>| {
            inline.clone().or_else(|| words.next().map(str::to_owned))
        };
        match flag {
            "-sn" | "-sP" => o.scan_type = ScanType::Discovery,
            "-sS" => o.scan_type = ScanType::TcpSyn,
            "-sT" => o.scan_type = ScanType::TcpConnect,
            "-sU" => o.scan_type = ScanType::Udp,
            "-sA" => o.scan_type = ScanType::Ack,
            "-sF" => o.scan_type = ScanType::Fin,
            "-sN" => o.scan_type = ScanType::Null,
            "-sX" => o.scan_type = ScanType::Xmas,
            "-sV" => o.service_detection = true,
            "-O" => o.os_detection = true,
            "-A" => {
                o.service_detection = true;
                o.os_detection = true;
                o.traceroute = true;
                o.scripts.push("default".into());
            }
            "-sC" => o.scripts.push("default".into()),
            "--traceroute" => o.traceroute = true,
            "-F" => o.port_range = Some(COMMON_PORTS.into()),
            "-T0" | "-T1" | "-T2" | "-T3" | "-T4" | "-T5" | "-T" => {
                let level = if flag == "-T" {
                    value(&mut words)
                } else {
                    Some(flag[2..].to_owned())
                };
                o.timing = match level.as_deref() {
                    Some("0") | Some("paranoid") => TimingTemplate::T0,
                    Some("1") | Some("sneaky") => TimingTemplate::T1,
                    Some("2") | Some("polite") => TimingTemplate::T2,
                    Some("4") | Some("aggressive") => TimingTemplate::T4,
                    Some("5") | Some("insane") => TimingTemplate::T5,
                    _ => TimingTemplate::T3,
                };
            }
            "-p" => match value(&mut words).map(|p| nmap_service::parse_ports(&p)) {
                Some(Ok(p)) => o.port_range = Some(p),
                _ => warnings.push("Portliste nicht übernommen".into()),
            },
            "--exclude-ports" => match value(&mut words).map(|p| nmap_service::parse_ports(&p)) {
                Some(Ok(p)) => o.excluded_ports = Some(p),
                _ => warnings.push("--exclude-ports nicht übernommen".into()),
            },
            "--script" => {
                for name in value(&mut words).unwrap_or_default().split(',') {
                    if nmap_service::check_script_name(name).is_ok() {
                        o.scripts.push(name.to_owned());
                    } else {
                        warnings.push(format!(
                            "Skript „{name}“ abgelehnt (nur Namen, keine Pfade)"
                        ));
                    }
                }
            }
            "--max-parallelism" => match value(&mut words).and_then(|v| v.parse().ok()) {
                Some(n) => o.max_parallelism = Some(n),
                None => warnings.push("--max-parallelism nicht übernommen".into()),
            },
            "--host-timeout" => match value(&mut words).and_then(|v| seconds(&v)) {
                Some(n) => o.host_timeout_secs = Some(n),
                None => warnings.push("--host-timeout nicht übernommen".into()),
            },
            "-v" | "-vv" | "-vvv" | "-d" | "-dd" | "--reason" | "--open" => {}
            _ if !flag.starts_with('-') => warnings.push(format!(
                "Ziel „{flag}“ ignoriert (Profile haben keine Ziele)"
            )),
            other => warnings.push(format!(
                "Option „{other}“ wird nicht unterstützt und wurde weggelassen"
            )),
        }
    }
    o.scripts.dedup();
    if o.scan_type == ScanType::Discovery {
        o.port_range = None;
        o.service_detection = false;
        o.os_detection = false;
    }
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_seven_builtin_profiles_are_valid() {
        let all = builtins();
        assert_eq!(all.len(), 7);
        for p in &all {
            check_options(&p.options).unwrap_or_else(|e| panic!("{}: {}", p.name, e.message));
        }
        let names: Vec<_> = all.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "Quick Scan",
                "Full TCP Scan",
                "UDP Scan",
                "Service Discovery",
                "OS Detection",
                "Network Discovery",
                "Security Audit"
            ]
        );
    }

    #[test]
    fn user_profiles_can_be_saved_changed_and_deleted() {
        let storage = Storage::open_in_memory().unwrap();
        let mut draft = ProfileDraft {
            id: None,
            name: " Mein Profil ".into(),
            description: "x".into(),
            options: builtins()[3].options.clone(),
        };
        let saved = storage.save_profile(&draft).unwrap();
        assert_eq!(saved.name, "Mein Profil");
        assert!(saved.id.starts_with("user:"));
        assert_eq!(storage.list_profiles().unwrap().len(), 8);
        draft.id = Some(saved.id.clone());
        draft.name = "Umbenannt".into();
        assert_eq!(storage.save_profile(&draft).unwrap().name, "Umbenannt");
        storage.delete_profile(&saved.id).unwrap();
        assert_eq!(storage.list_profiles().unwrap().len(), 7);

        draft.id = Some("builtin:quick".into());
        assert!(
            storage.save_profile(&draft).is_err(),
            "built in ones are read only"
        );
        assert!(storage.delete_profile("builtin:quick").is_err());
        draft.id = None;
        draft.options.port_range = Some("80;id".into());
        assert!(storage.save_profile(&draft).is_err());
        draft.options.port_range = None;
        draft.name = "\u{7}".into();
        assert!(storage.save_profile(&draft).is_err());
    }

    #[test]
    fn exports_and_imports_json() {
        let json = export_json(&builtins()[..2]);
        let (drafts, warnings) = parse_import(&json).unwrap();
        assert!(warnings.is_empty());
        assert_eq!(drafts.len(), 2);
        assert_eq!(drafts[0].options, builtins()[0].options);
        assert!(parse_import("{\"format\":\"other\",\"version\":1,\"profiles\":[]}").is_err());
        assert!(parse_import("{ broken").is_err());
    }

    #[test]
    fn imports_zenmap_profiles_and_drops_what_is_not_safe() {
        let usp = "[Intense scan]\r\ncommand = nmap -T4 -A -v\r\ndescription = An intense scan\r\n\
                   [Evil]\ncommand = nmap -oN /tmp/out -iL /etc/hosts --script /tmp/evil.nse --datadir /tmp -p 80 192.168.1.1\n\
                   [Ping]\ncommand = nmap -sn\n";
        let (drafts, warnings) = parse_import(usp).unwrap();
        assert_eq!(drafts.len(), 3);
        let intense = &drafts[0];
        assert_eq!(intense.name, "Intense scan");
        assert_eq!(intense.options.timing, TimingTemplate::T4);
        assert!(intense.options.os_detection && intense.options.traceroute);
        assert_eq!(intense.options.scripts, ["default"]);
        let evil = &drafts[1];
        assert_eq!(evil.options.port_range.as_deref(), Some("80"));
        assert!(evil.options.scripts.is_empty());
        for needle in ["-oN", "-iL", "/tmp/evil.nse", "--datadir", "192.168.1.1"] {
            assert!(
                warnings.iter().any(|w| w.contains(needle)),
                "{needle} is reported: {warnings:?}"
            );
        }
        assert_eq!(drafts[2].options.scan_type, ScanType::Discovery);
    }
}
