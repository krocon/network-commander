//! Global search (prompt 011): stored devices, open services, scans, captures, speed tests and
//! cached Zabbix hosts of one project. Fixed statements with parameters; the user's text is a
//! `LIKE` pattern with `%`, `_` and `\` escaped, never part of the SQL.

use crate::error::{AppError, AppResult};
use crate::models::project::GlobalSearchHit;
use crate::services::storage_service::Storage;
use rusqlite::params;

pub const MAX_PER_GROUP: u32 = 25;
const MAX_QUERY: usize = 200;

/// `LIKE` pattern for "contains `text`" with `\` as escape character.
pub fn like_pattern(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('%');
    for c in text.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

impl Storage {
    pub fn global_search(
        &self,
        query: &str,
        project: i64,
        limit: u32,
    ) -> AppResult<Vec<GlobalSearchHit>> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        if q.chars().count() > MAX_QUERY {
            return Err(AppError::invalid("Suchtext ist zu lang"));
        }
        let limit = limit.clamp(1, MAX_PER_GROUP);
        let pat = like_pattern(q);
        let conn = self.conn();
        let mut hits = Vec::new();

        // devices: newest sighting per address
        let mut stmt = conn.prepare(
            "SELECT h.scan_id, h.id, COALESCE(h.ip, h.ipv6, h.mac, ''), h.hostname, h.mac, h.vendor, h.os_name, s.label \
             FROM scan_hosts h JOIN scans s ON s.id = h.scan_id \
             WHERE s.project_id = ?1 AND (h.ip LIKE ?2 ESCAPE '\\' OR h.ipv6 LIKE ?2 ESCAPE '\\' \
               OR h.hostname LIKE ?2 ESCAPE '\\' OR h.mac LIKE ?2 ESCAPE '\\' OR h.vendor LIKE ?2 ESCAPE '\\' \
               OR h.os_name LIKE ?2 ESCAPE '\\') \
             AND h.id = (SELECT h2.id FROM scan_hosts h2 JOIN scans s2 ON s2.id = h2.scan_id \
                         WHERE s2.project_id = ?1 AND COALESCE(h2.ip, h2.ipv6, h2.mac, '') = COALESCE(h.ip, h.ipv6, h.mac, '') \
                         ORDER BY s2.started_at DESC, h2.id DESC LIMIT 1) \
             ORDER BY s.started_at DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![project, pat, limit], |r| {
            let addr: String = r.get(2)?;
            let host: Option<String> = r.get(3)?;
            let parts: Vec<String> = [r.get::<_, Option<String>>(4)?, r.get(5)?, r.get(6)?]
                .into_iter()
                .flatten()
                .collect();
            Ok(GlobalSearchHit {
                kind: "device".into(),
                title: match &host {
                    Some(h) => format!("{h} ({addr})"),
                    None => addr,
                },
                detail: format!(
                    "{}Scan „{}“",
                    if parts.is_empty() {
                        String::new()
                    } else {
                        format!("{} · ", parts.join(" · "))
                    },
                    r.get::<_, String>(7)?
                ),
                id: r.get(0)?,
                sub_id: Some(r.get::<_, i64>(1)?.to_string()),
            })
        })?;
        hits.extend(rows.collect::<Result<Vec<_>, _>>()?);

        // open services of the newest scan they appear in
        let mut stmt = conn.prepare(
            "SELECT s.id, h.id, COALESCE(h.ip, h.ipv6, ''), p.port, p.protocol, p.service_name, p.product, p.version \
             FROM scan_ports p JOIN scan_hosts h ON h.id = p.host_id JOIN scans s ON s.id = h.scan_id \
             WHERE s.project_id = ?1 AND p.state = 'open' AND (p.service_name LIKE ?2 ESCAPE '\\' \
               OR p.product LIKE ?2 ESCAPE '\\' OR p.version LIKE ?2 ESCAPE '\\' OR CAST(p.port AS TEXT) = ?4) \
             ORDER BY s.started_at DESC, p.port LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![project, pat, limit, q], |r| {
            let product: Vec<String> = [r.get::<_, Option<String>>(6)?, r.get(7)?]
                .into_iter()
                .flatten()
                .collect();
            Ok(GlobalSearchHit {
                kind: "service".into(),
                title: format!(
                    "{}/{} {}",
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?.unwrap_or_default()
                )
                .trim()
                .to_owned(),
                detail: format!("{} {}", r.get::<_, String>(2)?, product.join(" "))
                    .trim()
                    .to_owned(),
                id: r.get(0)?,
                sub_id: Some(r.get::<_, i64>(1)?.to_string()),
            })
        })?;
        hits.extend(rows.collect::<Result<Vec<_>, _>>()?);

        let mut stmt = conn.prepare(
            "SELECT id, label, targets_json, started_at, status FROM scans WHERE project_id = ?1 \
             AND (label LIKE ?2 ESCAPE '\\' OR targets_json LIKE ?2 ESCAPE '\\') \
             ORDER BY started_at DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![project, pat, limit], |r| {
            let targets: Vec<String> =
                serde_json::from_str(&r.get::<_, String>(2)?).unwrap_or_default();
            Ok(GlobalSearchHit {
                kind: "scan".into(),
                title: r.get(1)?,
                detail: format!("Scan #{} · {}", r.get::<_, i64>(0)?, targets.join(", ")),
                id: r.get(0)?,
                sub_id: None,
            })
        })?;
        hits.extend(rows.collect::<Result<Vec<_>, _>>()?);

        let mut stmt = conn.prepare(
            "SELECT id, name, interface_name, packet_count FROM captures WHERE project_id = ?1 \
             AND (name LIKE ?2 ESCAPE '\\' OR file_path LIKE ?2 ESCAPE '\\' OR interface_name LIKE ?2 ESCAPE '\\' \
               OR notes LIKE ?2 ESCAPE '\\') ORDER BY started_at DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![project, pat, limit], |r| {
            Ok(GlobalSearchHit {
                kind: "capture".into(),
                title: r.get(1)?,
                detail: format!(
                    "Mitschnitt{} · {} Pakete",
                    r.get::<_, Option<String>>(2)?
                        .map(|i| format!(" auf {i}"))
                        .unwrap_or_default(),
                    r.get::<_, i64>(3)?
                ),
                id: r.get(0)?,
                sub_id: None,
            })
        })?;
        hits.extend(rows.collect::<Result<Vec<_>, _>>()?);

        let mut stmt = conn.prepare(
            "SELECT id, label, server_address, location FROM speed_tests WHERE project_id = ?1 \
             AND (label LIKE ?2 ESCAPE '\\' OR server_address LIKE ?2 ESCAPE '\\' OR location LIKE ?2 ESCAPE '\\') \
             ORDER BY started_at DESC LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![project, pat, limit], |r| {
            Ok(GlobalSearchHit {
                kind: "speedTest".into(),
                title: r.get(1)?,
                detail: format!(
                    "Speed Test gegen {}{}",
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?
                        .map(|l| format!(" · {l}"))
                        .unwrap_or_default()
                ),
                id: r.get(0)?,
                sub_id: None,
            })
        })?;
        hits.extend(rows.collect::<Result<Vec<_>, _>>()?);

        let mut stmt = conn.prepare(
            "SELECT c.server_id, c.hostid, c.name, c.ip, c.dns, s.name FROM zabbix_host_cache c \
             JOIN zabbix_servers s ON s.id = c.server_id \
             WHERE (EXISTS (SELECT 1 FROM project_zabbix_servers m WHERE m.server_id = c.server_id AND m.project_id = ?1) \
               OR NOT EXISTS (SELECT 1 FROM project_zabbix_servers m WHERE m.server_id = c.server_id)) \
             AND (c.name LIKE ?2 ESCAPE '\\' OR c.ip LIKE ?2 ESCAPE '\\' OR c.dns LIKE ?2 ESCAPE '\\' \
               OR c.mac LIKE ?2 ESCAPE '\\') ORDER BY c.name LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![project, pat, limit], |r| {
            let addr: Vec<String> = [r.get::<_, Option<String>>(3)?, r.get(4)?]
                .into_iter()
                .flatten()
                .filter(|s| !s.is_empty())
                .collect();
            Ok(GlobalSearchHit {
                kind: "zabbixHost".into(),
                title: r.get(2)?,
                detail: format!("Zabbix {} · {}", r.get::<_, String>(5)?, addr.join(", ")),
                id: r.get(0)?,
                sub_id: Some(r.get(1)?),
            })
        })?;
        hits.extend(rows.collect::<Result<Vec<_>, _>>()?);
        Ok(hits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::project::ProjectDraft;

    fn seed(s: &Storage) {
        let c = s.conn();
        c.execute_batch(
            "INSERT INTO scans (id, label, targets_json, options_json, status, started_at, command_line, project_id) \
               VALUES (1, 'Büro', '[\"10.0.0.0/24\"]', '{}', 'finished', 100, 'nmap', 1), \
                      (2, 'Büro neu', '[\"10.0.0.0/24\"]', '{}', 'finished', 200, 'nmap', 1), \
                      (3, 'Kunde', '[\"192.168.9.0/24\"]', '{}', 'finished', 300, 'nmap', 2);
             INSERT INTO scan_hosts (id, scan_id, ip, hostname, status, mac, vendor, os_name, open_port_count, last_seen) \
               VALUES (1, 1, '10.0.0.5', 'nas', 'up', 'AA:BB', 'Synology', 'Linux', 1, 100), \
                      (2, 2, '10.0.0.5', 'nas', 'up', 'AA:BB', 'Synology', 'Linux', 1, 200), \
                      (3, 2, '10.0.0.7', '100%_sicher', 'up', NULL, NULL, NULL, 0, 200), \
                      (4, 3, '192.168.9.5', 'nas-kunde', 'up', NULL, NULL, NULL, 0, 300);
             INSERT INTO scan_ports (host_id, port, protocol, state, service_name, product, category) \
               VALUES (2, 443, 'tcp', 'open', 'https', 'nginx', 'web'), (2, 22, 'tcp', 'closed', 'ssh', NULL, 'ssh');
             INSERT INTO captures (id, name, file_path, started_at, is_live, project_id, packet_count) \
               VALUES (1, 'nas-dump', '/x/a.pcapng', 1, 0, 1, 42);
             INSERT INTO speed_tests (id, label, mode, protocol, server_address, port, config_json, status, started_at, project_id) \
               VALUES (1, 'Nachts', 'client', 'tcp', 'nas.local', 5201, '{}', 'finished', 1, 1);",
        )
        .unwrap();
    }

    #[test]
    fn escapes_like_wildcards() {
        assert_eq!(like_pattern("50%_a\\b"), "%50\\%\\_a\\\\b%");
        assert_eq!(like_pattern("it's"), "%it's%");
    }

    #[test]
    fn finds_devices_services_scans_captures_and_tests_of_the_project() {
        let s = Storage::open_in_memory().unwrap();
        s.save_project(&ProjectDraft {
            id: None,
            name: "Kunde".into(),
            description: None,
            color_token: None,
            zabbix_server_ids: vec![],
        })
        .unwrap();
        seed(&s);
        let hits = s.global_search("nas", 1, 25).unwrap();
        let kinds: Vec<&str> = hits.iter().map(|h| h.kind.as_str()).collect();
        assert_eq!(kinds, ["device", "capture", "speedTest"]);
        assert_eq!(hits[0].id, 2, "the newest sighting of the device");
        assert_eq!(hits[0].sub_id.as_deref(), Some("2"));
        assert!(hits[0].detail.contains("Synology"));
        assert!(
            !hits.iter().any(|h| h.title.contains("kunde")),
            "other project"
        );

        let hits = s.global_search("nginx", 1, 25).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, "service");
        assert_eq!(hits[0].title, "443/tcp https");
        assert_eq!(s.global_search("443", 1, 25).unwrap()[0].kind, "service");
        assert!(
            s.global_search("ssh", 1, 25).unwrap().is_empty(),
            "closed ports are no hit"
        );

        // wildcards are literal: "%" alone matches only the host named 100%_sicher
        let hits = s.global_search("%", 1, 25).unwrap();
        assert_eq!(hits.len(), 1);
        assert!(hits[0].title.starts_with("100%_sicher"));
        assert!(s.global_search("_", 1, 25).unwrap().len() == 1);
        assert!(s.global_search("' OR 1=1 --", 1, 25).unwrap().is_empty());

        assert_eq!(
            s.global_search("Büro", 1, 1).unwrap().len(),
            1,
            "limit per group"
        );
        assert_eq!(s.global_search("Kunde", 2, 25).unwrap().len(), 2);
        assert!(s.global_search("  ", 1, 25).unwrap().is_empty());
        assert!(s.global_search(&"x".repeat(201), 1, 25).is_err());
    }
}
