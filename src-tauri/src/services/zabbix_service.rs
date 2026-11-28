//! Network Monitoring with Zabbix, free of Tauri: servers (SQLite, migration 7, without secrets),
//! their tokens or passwords (OS keychain only), hosts, metrics, discovery, the dashboard figures,
//! history and trends, problems, acknowledgements and the notification setup of Zabbix.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::zabbix::{
    Acknowledge, AcknowledgeRequest, ActionInfo, AlertInfo, AuthMode, DiscoveredHost,
    DiscoveryRule, HostMetrics, InterfaceTraffic, MediaTypeInfo, MetricHistoryQuery, MetricKind,
    MetricSeries, NamedCount, ProblemFilter, RawItem, TimeRange, ZabbixConnectionStatus,
    ZabbixDashboardSummary, ZabbixDiscovery, ZabbixHost, ZabbixIntegrations, ZabbixProblem,
    ZabbixServer, ZabbixServerDraft,
};
use crate::models::{now_ms, NewEvent, Severity};
use crate::services::event_log::EventLog;
use crate::services::secrets::{zabbix_key, Secret, SecretStore};
use crate::services::storage_service::Storage;
use crate::services::zabbix_client::{
    self, int_of, map_metrics, normalize_url, num_of, opt_str, parse_host, parse_item, str_of,
    Item, ZabbixClient,
};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex};

pub const MIGRATION: &str = "
    CREATE TABLE zabbix_servers (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        name               TEXT NOT NULL,
        url                TEXT NOT NULL,
        api_endpoint       TEXT NOT NULL,
        auth_mode          TEXT NOT NULL,
        username           TEXT,
        allow_insecure_tls INTEGER NOT NULL DEFAULT 0,
        enabled            INTEGER NOT NULL DEFAULT 1,
        secret_set         INTEGER NOT NULL DEFAULT 0,
        last_status        TEXT NOT NULL DEFAULT 'unknown',
        last_version       TEXT,
        last_checked_at    INTEGER,
        last_error         TEXT,
        created_at         INTEGER NOT NULL,
        updated_at         INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE zabbix_host_cache (
        server_id   INTEGER NOT NULL REFERENCES zabbix_servers (id) ON DELETE CASCADE,
        hostid      TEXT NOT NULL,
        name        TEXT NOT NULL,
        ip          TEXT,
        dns         TEXT,
        status      TEXT NOT NULL,
        available   TEXT NOT NULL,
        device_type TEXT NOT NULL,
        groups_json TEXT NOT NULL,
        snmp_json   TEXT NOT NULL,
        synced_at   INTEGER NOT NULL,
        PRIMARY KEY (server_id, hostid)
    ) STRICT;
    CREATE TABLE zabbix_seen_events (
        server_id INTEGER NOT NULL REFERENCES zabbix_servers (id) ON DELETE CASCADE,
        event_id  TEXT NOT NULL,
        seen_at   INTEGER NOT NULL,
        PRIMARY KEY (server_id, event_id)
    ) STRICT;
";

/// Problems of this severity and higher reach the activity feed (4 = High, 5 = Disaster).
pub const ALERT_MIN_SEVERITY: u8 = 4;
/// Points of one series at most; more are averaged in buckets.
pub const MAX_POINTS: usize = 2000;
/// Hosts of one history query at most.
pub const MAX_HISTORY_HOSTS: usize = 10;

const SERVER_COLUMNS: &str = "id, name, url, api_endpoint, auth_mode, username, allow_insecure_tls, \
    enabled, secret_set, last_status, last_version, last_checked_at, last_error, created_at, updated_at";

fn server_row(row: &rusqlite::Row) -> rusqlite::Result<ZabbixServer> {
    Ok(ZabbixServer {
        id: row.get(0)?,
        name: row.get(1)?,
        url: row.get(2)?,
        api_endpoint: row.get(3)?,
        auth_mode: AuthMode::parse(&row.get::<_, String>(4)?),
        username: row.get(5)?,
        allow_insecure_tls: row.get::<_, i64>(6)? != 0,
        enabled: row.get::<_, i64>(7)? != 0,
        has_secret: row.get::<_, i64>(8)? != 0,
        last_status: row.get(9)?,
        last_version: row.get(10)?,
        last_checked_at: row.get(11)?,
        last_error: row.get(12)?,
        created_at: row.get(13)?,
        updated_at: row.get(14)?,
    })
}

impl Storage {
    pub fn zabbix_servers(&self) -> AppResult<Vec<ZabbixServer>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT {SERVER_COLUMNS} FROM zabbix_servers ORDER BY name COLLATE NOCASE, id"
        ))?;
        let rows = stmt.query_map([], server_row)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn zabbix_server(&self, id: i64) -> AppResult<ZabbixServer> {
        self.conn()
            .query_row(
                &format!("SELECT {SERVER_COLUMNS} FROM zabbix_servers WHERE id = ?1"),
                [id],
                server_row,
            )
            .optional()?
            .ok_or_else(|| {
                AppError::new(ErrorCode::NotFound, format!("Zabbix-Server {id} unbekannt"))
            })
    }

    fn zabbix_status(
        &self,
        id: i64,
        status: &str,
        version: Option<&str>,
        error: Option<&str>,
    ) -> AppResult<()> {
        self.conn().execute(
            "UPDATE zabbix_servers SET last_status = ?2, last_version = COALESCE(?3, last_version), \
             last_error = ?4, last_checked_at = ?5 WHERE id = ?1",
            params![id, status, version, error, now_ms()],
        )?;
        Ok(())
    }

    fn zabbix_seen(&self, server: i64, event_ids: &[String]) -> AppResult<HashSet<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare_cached(
            "SELECT 1 FROM zabbix_seen_events WHERE server_id = ?1 AND event_id = ?2",
        )?;
        let mut seen = HashSet::new();
        for id in event_ids {
            if stmt.exists(params![server, id])? {
                seen.insert(id.clone());
            }
        }
        Ok(seen)
    }

    fn zabbix_mark_seen(&self, server: i64, event_id: &str) -> AppResult<()> {
        self.conn().execute(
            "INSERT OR IGNORE INTO zabbix_seen_events (server_id, event_id, seen_at) VALUES (?1, ?2, ?3)",
            params![server, event_id, now_ms()],
        )?;
        Ok(())
    }

    pub(crate) fn zabbix_cache_hosts(&self, server: i64, hosts: &[ZabbixHost]) -> AppResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM zabbix_host_cache WHERE server_id = ?1",
            [server],
        )?;
        {
            let mut stmt = tx.prepare(
                "INSERT INTO zabbix_host_cache (server_id, hostid, name, ip, dns, status, available, \
                 device_type, groups_json, snmp_json, synced_at, mac, ips_json) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            )?;
            let now = now_ms();
            for h in hosts {
                let snmp: Vec<String> = h
                    .interfaces
                    .iter()
                    .filter_map(|i| i.snmp.as_ref().map(|s| s.version.clone()))
                    .collect();
                stmt.execute(params![
                    server,
                    h.host_id,
                    h.name,
                    h.ip,
                    h.dns,
                    if h.monitored { "monitored" } else { "disabled" },
                    h.available,
                    h.device_type,
                    serde_json::to_string(&h.groups).unwrap_or_default(),
                    serde_json::to_string(&snmp).unwrap_or_default(),
                    now,
                    h.mac,
                    serde_json::to_string(&host_ips(h)).unwrap_or_default(),
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Cached hosts of all servers (topology, prompt 010).
    pub fn zabbix_cached_hosts(&self) -> AppResult<Vec<(i64, ZabbixHost)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT server_id, hostid, name, ip, dns, status, available, device_type, groups_json, snmp_json, \
             mac FROM zabbix_host_cache ORDER BY server_id, name",
        )?;
        let rows = stmt.query_map([], |row| {
            let groups: String = row.get(8)?;
            let snmp: String = row.get(9)?;
            let ip: Option<String> = row.get(3)?;
            Ok((
                row.get::<_, i64>(0)?,
                ZabbixHost {
                    host_id: row.get(1)?,
                    host: row.get(2)?,
                    name: row.get(2)?,
                    monitored: row.get::<_, String>(5)? == "monitored",
                    available: row.get(6)?,
                    segment: ip.as_deref().and_then(zabbix_client::segment_of),
                    ip,
                    dns: row.get(4)?,
                    device_type: row.get(7)?,
                    groups: serde_json::from_str(&groups).unwrap_or_default(),
                    templates: Vec::new(),
                    interfaces: Vec::new(),
                    snmp_version: serde_json::from_str::<Vec<String>>(&snmp)
                        .ok()
                        .and_then(|v| v.into_iter().next()),
                    mac: row.get(10)?,
                },
            ))
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }
}

/// What the topology needs of one server.
#[derive(Debug, Clone, Default)]
pub struct ZabbixTopology {
    pub hosts: Vec<ZabbixHost>,
    /// Host id → highest severity of an open problem.
    pub severities: HashMap<String, u8>,
    pub links: Vec<MapLink>,
    pub notes: Vec<String>,
}

/// A link between two host elements of a Zabbix map.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MapLink {
    pub host_a: String,
    pub host_b: String,
    pub map: String,
}

/// Links of `map.get` whose both ends are single hosts (element type 0); links to images, maps,
/// triggers or host groups prove no device connection and are left out.
pub fn parse_map_links(maps: &Value) -> Vec<MapLink> {
    let mut out = Vec::new();
    for map in maps.as_array().into_iter().flatten() {
        let name = str_of(map, "name");
        let mut host_of: HashMap<String, String> = HashMap::new();
        for el in map
            .get("selements")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if str_of(el, "elementtype") != "0" {
                continue;
            }
            let hosts: Vec<String> = el
                .get("elements")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|e| opt_str(e, "hostid")).collect())
                .unwrap_or_default();
            if let [host] = hosts.as_slice() {
                host_of.insert(str_of(el, "selementid"), host.clone());
            }
        }
        for link in map
            .get("links")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let a = host_of.get(&str_of(link, "selementid1"));
            let b = host_of.get(&str_of(link, "selementid2"));
            if let (Some(a), Some(b)) = (a, b) {
                if a != b {
                    out.push(MapLink {
                        host_a: a.clone(),
                        host_b: b.clone(),
                        map: name.clone(),
                    });
                }
            }
        }
    }
    out
}

/// Every IP address of a host's interfaces, main address first.
pub fn host_ips(h: &ZabbixHost) -> Vec<String> {
    let mut ips: Vec<String> = h.ip.iter().cloned().collect();
    for ip in h.interfaces.iter().filter_map(|i| i.ip.clone()) {
        if !ip.is_empty() && !ips.contains(&ip) {
            ips.push(ip);
        }
    }
    ips
}

/// Seconds `[from, to]` of a range at `now` (seconds).
pub fn range_secs(range: TimeRange, now: i64) -> AppResult<(i64, i64)> {
    let back = |s: i64| Ok((now - s, now));
    match range {
        TimeRange::Last15m => back(15 * 60),
        TimeRange::Last1h => back(3600),
        TimeRange::Last24h => back(86_400),
        TimeRange::Last7d => back(7 * 86_400),
        TimeRange::Last30d => back(30 * 86_400),
        TimeRange::Custom { from_ts, to_ts } => {
            if from_ts >= to_ts {
                return Err(AppError::invalid("der Anfang muss vor dem Ende liegen"));
            }
            if to_ts - from_ts > 366 * 86_400 {
                return Err(AppError::invalid("höchstens ein Jahr"));
            }
            Ok((from_ts, to_ts))
        }
    }
}

/// Longer than 48 hours: hourly trends instead of raw history.
pub fn use_trends(from: i64, to: i64) -> bool {
    to - from > 48 * 3600
}

/// At most `max` points: neighbours averaged in buckets.
pub fn downsample(points: &[(i64, f64)], max: usize) -> (Vec<(i64, f64)>, bool) {
    if points.len() <= max || max == 0 {
        return (points.to_vec(), false);
    }
    let size = points.len().div_ceil(max);
    let out = points
        .chunks(size)
        .map(|c| {
            let t = c[c.len() / 2].0;
            (t, c.iter().map(|p| p.1).sum::<f64>() / c.len() as f64)
        })
        .collect();
    (out, true)
}

/// The items a chart of `kind` reads, with label, unit and a factor (or "100 −" for CPU idle).
pub fn history_items(kind: MetricKind, items: &[Item]) -> Vec<(String, String, Item, Transform)> {
    let busiest = || -> Option<String> {
        let mut by: BTreeMap<String, f64> = BTreeMap::new();
        for i in items
            .iter()
            .filter(|i| i.key.starts_with("net.if.in[") || i.key.starts_with("net.if.out["))
        {
            let suffix = i
                .key
                .split_once('[')
                .map(|x| x.1.to_owned())
                .unwrap_or_default();
            *by.entry(suffix).or_default() += i.value.unwrap_or(0.0);
        }
        by.into_iter()
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .map(|x| x.0)
    };
    let find = |pred: &dyn Fn(&Item) -> bool| items.iter().find(|i| pred(i)).cloned();
    match kind {
        MetricKind::Throughput => {
            let Some(suffix) = busiest() else {
                return Vec::new();
            };
            ["in", "out"]
                .iter()
                .filter_map(|dir| {
                    find(&|i| i.key == format!("net.if.{dir}[{suffix}")).map(|i| {
                        (
                            format!(
                                "{} {}",
                                if *dir == "in" { "In" } else { "Out" },
                                suffix.trim_end_matches(']')
                            ),
                            "bps".to_owned(),
                            i,
                            Transform::Factor(1.0),
                        )
                    })
                })
                .collect()
        }
        MetricKind::Cpu => find(&|i| {
            (i.key.starts_with("system.cpu.util") || i.key.starts_with("cpu.util"))
                && !i.key.contains("idle")
        })
        .map(|i| vec![("CPU".into(), "%".into(), i, Transform::Factor(1.0))])
        .or_else(|| {
            find(&|i| i.key.starts_with("system.cpu.util") && i.key.contains("idle"))
                .map(|i| vec![("CPU".into(), "%".into(), i, Transform::Inverse)])
        })
        .unwrap_or_default(),
        MetricKind::Memory => find(&|i| {
            ["vm.memory.utilization", "vm.memory.pused", "vm.memory.util"]
                .iter()
                .any(|p| i.key.starts_with(p))
                || i.key == "vm.memory.size[pused]"
        })
        .map(|i| vec![("RAM".into(), "%".into(), i, Transform::Factor(1.0))])
        .unwrap_or_default(),
        MetricKind::PacketErrors => {
            let suffix = busiest();
            ["in", "out"]
                .iter()
                .filter_map(|dir| {
                    find(&|i| match &suffix {
                        Some(s) => {
                            i.key.starts_with(&format!("net.if.{dir}.errors["))
                                && i.key.contains(
                                    s.trim_end_matches(']').split('.').next_back().unwrap_or(""),
                                )
                        }
                        None => i.key.starts_with(&format!("net.if.{dir}.errors[")),
                    })
                    .map(|i| {
                        (
                            format!("Fehler {dir}"),
                            String::new(),
                            i,
                            Transform::Factor(1.0),
                        )
                    })
                })
                .collect()
        }
        MetricKind::Latency => find(&|i| i.key.starts_with("icmppingsec"))
            .map(|i| vec![("Latenz".into(), "ms".into(), i, Transform::Factor(1000.0))])
            .unwrap_or_default(),
        MetricKind::Availability => find(&|i| {
            i.key == "icmpping" || i.key.starts_with("icmpping[") || i.key == "agent.ping"
        })
        .map(|i| {
            vec![(
                "Verfügbarkeit".into(),
                "%".into(),
                i,
                Transform::Factor(100.0),
            )]
        })
        .unwrap_or_default(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Transform {
    Factor(f64),
    /// `100 − value` (CPU idle).
    Inverse,
}

impl Transform {
    pub fn apply(self, v: f64) -> f64 {
        match self {
            Transform::Factor(f) => v * f,
            Transform::Inverse => (100.0 - v).max(0.0),
        }
    }
}

fn ack_actions(action: i64) -> Vec<String> {
    let mut out = Vec::new();
    for (bit, name) in [
        (1, "geschlossen"),
        (2, "quittiert"),
        (4, "Nachricht"),
        (8, "Schweregrad"),
        (16, "Quittung aufgehoben"),
        (32, "unterdrückt"),
        (64, "Unterdrückung aufgehoben"),
    ] {
        if action & bit != 0 {
            out.push(name.to_owned());
        }
    }
    out
}

fn parse_ack(v: &Value) -> Acknowledge {
    let user = opt_str(v, "username")
        .or_else(|| {
            let full = format!("{} {}", str_of(v, "name"), str_of(v, "surname"))
                .trim()
                .to_owned();
            (!full.is_empty()).then_some(full)
        })
        .unwrap_or_else(|| format!("Benutzer {}", str_of(v, "userid")));
    Acknowledge {
        clock: int_of(v, "clock").unwrap_or(0) * 1000,
        user,
        message: str_of(v, "message"),
        actions: ack_actions(int_of(v, "action").unwrap_or(0)),
    }
}

fn parse_alert(v: &Value) -> AlertInfo {
    let media = v
        .get("mediatypes")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(|m| opt_str(m, "name"));
    AlertInfo {
        clock: int_of(v, "clock").unwrap_or(0) * 1000,
        step: int_of(v, "esc_step").unwrap_or(0).max(0) as u32,
        media_type: media,
        send_to: str_of(v, "sendto"),
        status: match str_of(v, "status").as_str() {
            "1" => "sent",
            "2" => "failed",
            _ => "pending",
        }
        .into(),
        error: opt_str(v, "error"),
    }
}

/// A problem of `problem.get` (or `event.get`) with its trigger's details.
pub fn parse_problem(
    v: &Value,
    triggers: &HashMap<String, Value>,
    alerts: &HashMap<String, Vec<AlertInfo>>,
    resolved: &HashMap<String, i64>,
) -> ZabbixProblem {
    let event_id = str_of(v, "eventid");
    let trigger_id = str_of(v, "objectid");
    let trigger = triggers.get(&trigger_id);
    let host = trigger
        .and_then(|t| t.get("hosts"))
        .or_else(|| v.get("hosts"))
        .and_then(Value::as_array)
        .and_then(|a| a.first());
    let r_event = str_of(v, "r_eventid");
    ZabbixProblem {
        name: str_of(v, "name"),
        severity: int_of(v, "severity").unwrap_or(0).clamp(0, 5) as u8,
        clock: int_of(v, "clock").unwrap_or(0) * 1000,
        r_clock: int_of(v, "r_clock")
            .filter(|c| *c > 0)
            .map(|c| c * 1000)
            .or_else(|| resolved.get(&r_event).copied()),
        acknowledged: str_of(v, "acknowledged") == "1",
        acknowledges: v
            .get("acknowledges")
            .and_then(Value::as_array)
            .map(|a| a.iter().map(parse_ack).collect())
            .unwrap_or_default(),
        alerts: alerts.get(&event_id).cloned().unwrap_or_default(),
        expression: trigger.and_then(|t| opt_str(t, "expression")),
        manual_close: trigger.is_some_and(|t| str_of(t, "manual_close") == "1"),
        opdata: opt_str(v, "opdata").or_else(|| trigger.and_then(|t| opt_str(t, "opdata"))),
        host_id: host.and_then(|h| opt_str(h, "hostid")),
        host_name: host.and_then(|h| opt_str(h, "name")),
        event_id,
        trigger_id,
    }
}

fn check_ids(ids: &[String], max: usize, what: &str) -> AppResult<()> {
    if ids.is_empty() || ids.len() > max {
        return Err(AppError::invalid(format!("1 bis {max} {what}")));
    }
    if ids
        .iter()
        .any(|i| i.is_empty() || i.len() > 20 || !i.chars().all(|c| c.is_ascii_digit()))
    {
        return Err(AppError::invalid(format!("ungültige {what}")));
    }
    Ok(())
}

pub struct ZabbixService {
    storage: Arc<Storage>,
    secrets: Arc<dyn SecretStore>,
    events: EventLog,
    clients: Mutex<HashMap<i64, Arc<ZabbixClient>>>,
}

impl ZabbixService {
    pub fn new(storage: Arc<Storage>, secrets: Arc<dyn SecretStore>, events: EventLog) -> Self {
        Self {
            storage,
            secrets,
            events,
            clients: Mutex::new(HashMap::new()),
        }
    }

    fn record(&self, event: NewEvent) {
        if let Err(e) = self.events.record(event) {
            log::warn!("zabbix event not stored: {e}");
        }
    }

    pub fn servers(&self) -> AppResult<Vec<ZabbixServer>> {
        self.storage.zabbix_servers()
    }

    /// Saves a server; a new secret goes to the keychain (an empty one keeps the old secret).
    pub fn save(
        &self,
        draft: &ZabbixServerDraft,
        secret: Option<Secret>,
    ) -> AppResult<ZabbixServer> {
        let name = draft.name.trim();
        if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
            return Err(AppError::invalid("der Name braucht 1 bis 80 Zeichen"));
        }
        let (url, endpoint) = normalize_url(&draft.url)?;
        let username = draft
            .username
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(str::to_owned);
        if draft.auth_mode == AuthMode::Credentials && username.is_none() {
            return Err(AppError::invalid("Benutzername fehlt"));
        }
        if username
            .as_deref()
            .is_some_and(|u| u.len() > 255 || u.chars().any(char::is_control))
        {
            return Err(AppError::invalid("ungültiger Benutzername"));
        }
        let secret = secret.filter(|s| !s.is_empty());
        if secret.as_ref().is_some_and(|s| s.expose().len() > 4096) {
            return Err(AppError::invalid("Token oder Passwort zu lang"));
        }
        let now = now_ms();
        let id = match draft.id {
            Some(id) => {
                self.storage.zabbix_server(id)?;
                self.storage.conn().execute(
                    "UPDATE zabbix_servers SET name = ?2, url = ?3, api_endpoint = ?4, auth_mode = ?5, \
                     username = ?6, allow_insecure_tls = ?7, enabled = ?8, updated_at = ?9, last_status = 'unknown' WHERE id = ?1",
                    params![id, name, url, endpoint, draft.auth_mode.as_str(), username, draft.allow_insecure_tls, draft.enabled, now],
                )?;
                id
            }
            None => {
                if secret.is_none() {
                    return Err(AppError::invalid("API-Token bzw. Passwort fehlt"));
                }
                let conn = self.storage.conn();
                conn.execute(
                    "INSERT INTO zabbix_servers (name, url, api_endpoint, auth_mode, username, allow_insecure_tls, \
                     enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)",
                    params![name, url, endpoint, draft.auth_mode.as_str(), username, draft.allow_insecure_tls, draft.enabled, now],
                )?;
                conn.last_insert_rowid()
            }
        };
        if let Some(secret) = secret {
            if let Err(e) = self.secrets.set(&zabbix_key(id), &secret) {
                if draft.id.is_none() {
                    // a new server without its secret is no use
                    let _ = self
                        .storage
                        .conn()
                        .execute("DELETE FROM zabbix_servers WHERE id = ?1", [id]);
                }
                return Err(e);
            }
            self.storage.conn().execute(
                "UPDATE zabbix_servers SET secret_set = 1 WHERE id = ?1",
                [id],
            )?;
        }
        self.forget_client(id);
        self.storage.zabbix_server(id)
    }

    /// Deletes a server and its keychain entry.
    pub async fn delete(&self, id: i64) -> AppResult<()> {
        self.disconnect(id).await;
        self.storage.zabbix_server(id)?;
        self.secrets.delete(&zabbix_key(id))?;
        self.storage
            .conn()
            .execute("DELETE FROM zabbix_servers WHERE id = ?1", [id])?;
        Ok(())
    }

    fn forget_client(&self, id: i64) -> Option<Arc<ZabbixClient>> {
        self.clients
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&id)
    }

    /// Ends a login session (`user.logout`).
    pub async fn disconnect(&self, id: i64) {
        if let Some(client) = self.forget_client(id) {
            if self
                .storage
                .zabbix_server(id)
                .is_ok_and(|s| s.auth_mode == AuthMode::Credentials)
            {
                client.logout().await;
            }
        }
    }

    async fn connect(&self, id: i64) -> AppResult<Arc<ZabbixClient>> {
        if let Some(c) = self
            .clients
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&id)
            .cloned()
        {
            return Ok(c);
        }
        let server = self.storage.zabbix_server(id)?;
        if !server.enabled {
            return Err(AppError::invalid("dieser Zabbix-Server ist ausgeschaltet"));
        }
        let secret = self.secrets.get(&zabbix_key(id))?.ok_or_else(|| {
            AppError::new(
                ErrorCode::AuthFailed,
                "kein Token bzw. Passwort im Schlüsselbund",
            )
        })?;
        let mut client = ZabbixClient::new(&server.api_endpoint, server.allow_insecure_tls)?;
        client.api_version().await?;
        match server.auth_mode {
            AuthMode::Token => client.set_auth(Some(secret)),
            AuthMode::Credentials => {
                let session = client
                    .login(server.username.as_deref().unwrap_or(""), &secret)
                    .await?;
                client.set_auth(Some(session));
            }
        }
        let client = Arc::new(client);
        self.clients
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(id, client.clone());
        Ok(client)
    }

    /// A call; a session that ended (`Not authorized`) is opened once more.
    async fn call(&self, id: i64, method: &str, params: Value) -> AppResult<Value> {
        let client = self.connect(id).await?;
        match client.call(method, params.clone()).await {
            Err(e)
                if e.code == ErrorCode::AuthFailed
                    && self.storage.zabbix_server(id)?.auth_mode == AuthMode::Credentials =>
            {
                self.forget_client(id);
                self.connect(id).await?.call(method, params).await
            }
            other => other,
        }
    }

    /// Version and authentication; stores the state and reports changes.
    pub async fn test(&self, id: i64) -> AppResult<ZabbixConnectionStatus> {
        let server = self.storage.zabbix_server(id)?;
        self.disconnect(id).await;
        let result = async {
            let client = self.connect(id).await?;
            client
                .call("host.get", json!({ "output": ["hostid"], "limit": 1 }))
                .await?;
            Ok::<_, AppError>(client.version.clone())
        }
        .await;
        let insecure = server.api_endpoint.starts_with("http://") || server.allow_insecure_tls;
        let status = match &result {
            Ok(_) if insecure => "warning",
            Ok(_) => "online",
            Err(_) => "offline",
        };
        let (version, error) = match &result {
            Ok(v) => (v.clone(), None),
            Err(e) => (None, Some(e.message.clone())),
        };
        self.storage
            .zabbix_status(id, status, version.as_deref(), error.as_deref())?;
        let was_up = server.last_status == "online" || server.last_status == "warning";
        match (&result, was_up) {
            (Ok(_), false) => self.record(NewEvent {
                kind: "zabbix_connected",
                severity: Severity::Success,
                title: format!(
                    "Zabbix verbunden: {} ({})",
                    server.name,
                    version.clone().unwrap_or_default()
                ),
                detail: Some(server.url.clone()),
                source: "zabbix".into(),
            }),
            (Err(e), true) => self.record(NewEvent {
                kind: "zabbix_disconnected",
                severity: Severity::Warning,
                title: format!("Zabbix nicht mehr erreichbar: {}", server.name),
                detail: Some(e.message.clone()),
                source: "zabbix".into(),
            }),
            (Err(e), false) => self.record(NewEvent {
                kind: "zabbix_error",
                severity: Severity::Error,
                title: format!("Zabbix-Verbindung fehlgeschlagen: {}", server.name),
                detail: Some(e.message.clone()),
                source: "zabbix".into(),
            }),
            _ => {}
        }
        Ok(ZabbixConnectionStatus {
            server_id: id,
            ok: result.is_ok(),
            version,
            error,
            checked_at: now_ms(),
            insecure,
        })
    }

    async fn version(&self, id: i64) -> AppResult<String> {
        Ok(self.connect(id).await?.version.clone().unwrap_or_default())
    }

    pub async fn hosts(&self, id: i64, group_id: Option<String>) -> AppResult<Vec<ZabbixHost>> {
        let new_groups = zabbix_client::parse_version(&self.version(id).await?) >= (6, 2);
        let mut params = json!({
            "output": ["hostid", "host", "name", "status"],
            "selectInterfaces": ["interfaceid", "type", "main", "ip", "dns", "port", "available", "error", "details"],
            "selectParentTemplates": ["templateid", "name"],
            "selectInventory": ["type", "type_full", "macaddress_a"],
            "sortfield": "name",
            "limit": 10000,
        });
        params[if new_groups {
            "selectHostGroups"
        } else {
            "selectGroups"
        }] = json!(["groupid", "name"]);
        if let Some(g) = group_id {
            check_ids(std::slice::from_ref(&g), 1, "Gruppen-ID")?;
            params["groupids"] = json!([g]);
        }
        let result = self.call(id, "host.get", params).await?;
        let hosts: Vec<ZabbixHost> = result
            .as_array()
            .map(|a| a.iter().map(parse_host).collect())
            .unwrap_or_default();
        self.storage.zabbix_cache_hosts(id, &hosts)?;
        Ok(hosts)
    }

    async fn items(
        &self,
        id: i64,
        host_ids: &[String],
        search: Option<&str>,
    ) -> AppResult<Vec<(String, Item)>> {
        let mut params = json!({
            "output": ["itemid", "hostid", "name", "key_", "lastvalue", "lastclock", "units", "value_type"],
            "hostids": host_ids,
            "monitored": true,
            "limit": 20000,
        });
        if let Some(prefix) = search {
            params["search"] = json!({ "key_": prefix });
            params["startSearch"] = json!(true);
        }
        let result = self.call(id, "item.get", params).await?;
        Ok(result
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|v| (str_of(v, "hostid"), parse_item(v)))
                    .collect()
            })
            .unwrap_or_default())
    }

    pub async fn host_metrics(&self, id: i64, host_id: String) -> AppResult<HostMetrics> {
        check_ids(std::slice::from_ref(&host_id), 1, "Host-ID")?;
        let result = self
            .call(id, "item.get", json!({
                "output": ["itemid", "name", "key_", "lastvalue", "lastclock", "units", "value_type"],
                "hostids": [host_id.clone()],
                "monitored": true,
                "sortfield": "name",
                "limit": 5000,
            }))
            .await?;
        let raw: Vec<&Value> = result
            .as_array()
            .map(|a| a.iter().collect())
            .unwrap_or_default();
        let items: Vec<Item> = raw.iter().map(|v| parse_item(v)).collect();
        Ok(HostMetrics {
            host_id,
            metrics: map_metrics(&items),
            items: raw
                .iter()
                .map(|v| RawItem {
                    item_id: str_of(v, "itemid"),
                    name: str_of(v, "name"),
                    key: str_of(v, "key_"),
                    value: opt_str(v, "lastvalue").map(|s| s.chars().take(500).collect()),
                    units: str_of(v, "units"),
                    clock: int_of(v, "lastclock").filter(|c| *c > 0).map(|c| c * 1000),
                    value_type: int_of(v, "value_type").unwrap_or(0).clamp(0, 4) as u8,
                })
                .collect(),
        })
    }

    pub async fn discovery(&self, id: i64) -> AppResult<ZabbixDiscovery> {
        let mut notes = Vec::new();
        let count = |v: &Value, key: &str| -> u32 {
            match v.get(key) {
                Some(Value::String(s)) => s.parse().unwrap_or(0),
                Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as u32,
                Some(Value::Array(a)) => a.len() as u32,
                _ => 0,
            }
        };
        let groups = self
            .call(id, "hostgroup.get", json!({ "output": ["groupid", "name"], "selectHosts": "count", "sortfield": "name" }))
            .await?
            .as_array()
            .map(|a| a.iter().map(|g| NamedCount { id: str_of(g, "groupid"), name: str_of(g, "name"), count: count(g, "hosts") }).collect())
            .unwrap_or_default();
        let templates = self
            .call(id, "template.get", json!({ "output": ["templateid", "name"], "selectHosts": "count", "sortfield": "name" }))
            .await?
            .as_array()
            .map(|a| a.iter().map(|t| NamedCount { id: str_of(t, "templateid"), name: str_of(t, "name"), count: count(t, "hosts") }).collect::<Vec<_>>())
            .unwrap_or_default();
        let rules = match self
            .call(
                id,
                "drule.get",
                json!({ "output": ["druleid", "name", "iprange", "delay", "status"] }),
            )
            .await
        {
            Ok(v) => v
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|r| DiscoveryRule {
                            rule_id: str_of(r, "druleid"),
                            name: str_of(r, "name"),
                            ip_range: str_of(r, "iprange"),
                            delay: str_of(r, "delay"),
                            enabled: str_of(r, "status") == "0",
                        })
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) => {
                notes.push(format!("Discovery-Regeln: {}", e.message));
                Vec::new()
            }
        };
        let discovered = match self
            .call(id, "dhost.get", json!({ "output": ["dhostid", "druleid", "status", "lastup", "lastdown"], "selectDServices": ["ip"], "limit": 5000 }))
            .await
        {
            Ok(v) => v
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|d| DiscoveredHost {
                            dhost_id: str_of(d, "dhostid"),
                            rule_id: str_of(d, "druleid"),
                            ip: d.get("dservices").and_then(Value::as_array).and_then(|s| s.first()).and_then(|s| opt_str(s, "ip")),
                            up: str_of(d, "status") == "0",
                            last_up: int_of(d, "lastup").filter(|c| *c > 0).map(|c| c * 1000),
                            last_down: int_of(d, "lastdown").filter(|c| *c > 0).map(|c| c * 1000),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) => {
                notes.push(format!("Erkannte Geräte: {}", e.message));
                Vec::new()
            }
        };
        let mut segments: BTreeMap<String, u32> = BTreeMap::new();
        for (_, h) in self
            .storage
            .zabbix_cached_hosts()?
            .into_iter()
            .filter(|(s, _)| *s == id)
        {
            if let Some(seg) = h.segment {
                *segments.entry(seg).or_default() += 1;
            }
        }
        Ok(ZabbixDiscovery {
            groups,
            templates,
            segments: segments
                .into_iter()
                .map(|(name, count)| NamedCount {
                    id: name.clone(),
                    name,
                    count,
                })
                .collect(),
            rules,
            discovered,
            notes,
        })
    }

    // ---- prompt 009 ----

    pub async fn dashboard(&self, id: i64) -> AppResult<ZabbixDashboardSummary> {
        let hosts = self
            .call(id, "host.get", json!({ "output": ["hostid", "name"], "selectInterfaces": ["available"], "filter": { "status": 0 } }))
            .await?;
        let hosts = hosts.as_array().cloned().unwrap_or_default();
        let names: HashMap<String, String> = hosts
            .iter()
            .map(|h| (str_of(h, "hostid"), str_of(h, "name")))
            .collect();
        let (mut available, mut unavailable) = (0u32, 0u32);
        for h in &hosts {
            let states: Vec<String> = h
                .get("interfaces")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|i| str_of(i, "available")).collect())
                .unwrap_or_default();
            if states.iter().any(|s| s == "1") {
                available += 1;
            } else if !states.is_empty() && states.iter().all(|s| s == "2") {
                unavailable += 1;
            }
        }
        let problems = self.problems(id, ProblemFilter::default()).await?;
        let mut by = [0u32; 6];
        for p in &problems {
            by[p.severity as usize] += 1;
        }
        let ids: Vec<String> = names.keys().cloned().collect();
        let avg =
            |items: &[(String, Item)], transform: &dyn Fn(&Item) -> Option<f64>| -> Option<f64> {
                let v: Vec<f64> = items.iter().filter_map(|(_, i)| transform(i)).collect();
                (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64)
            };
        let (mut throughput, mut cpu, mut memory, mut latency) = (None, None, None, None);
        let mut traffic = Vec::new();
        if !ids.is_empty() {
            let net = self.items(id, &ids, Some("net.if.")).await?;
            let rates: Vec<&(String, Item)> = net
                .iter()
                .filter(|(_, i)| {
                    (i.key.starts_with("net.if.in[") || i.key.starts_with("net.if.out["))
                        && i.value.is_some()
                })
                .collect();
            if !rates.is_empty() {
                throughput = Some(rates.iter().filter_map(|(_, i)| i.value).sum());
            }
            let mut per: BTreeMap<(String, String), (f64, f64)> = BTreeMap::new();
            for (h, i) in &rates {
                let iface = i
                    .key
                    .split_once('[')
                    .map(|x| x.1.trim_end_matches(']').to_owned())
                    .unwrap_or_default();
                let e = per.entry((h.clone(), iface)).or_default();
                if i.key.starts_with("net.if.in[") {
                    e.0 += i.value.unwrap_or(0.0);
                } else {
                    e.1 += i.value.unwrap_or(0.0);
                }
            }
            traffic = per
                .into_iter()
                .map(|((h, iface), (i, o))| InterfaceTraffic {
                    host: names.get(&h).cloned().unwrap_or_default(),
                    host_id: h,
                    interface: iface,
                    in_bps: i,
                    out_bps: o,
                })
                .collect();
            traffic.sort_by(|a, b| (b.in_bps + b.out_bps).total_cmp(&(a.in_bps + a.out_bps)));
            traffic.truncate(5);
            let cpu_items = self.items(id, &ids, Some("system.cpu.util")).await?;
            cpu = avg(&cpu_items, &|i| {
                i.value.map(|v| {
                    if i.key.contains("idle") {
                        (100.0 - v).max(0.0)
                    } else {
                        v
                    }
                })
            });
            let mem_items = self.items(id, &ids, Some("vm.memory.")).await?;
            memory = avg(&mem_items, &|i| {
                (i.key.starts_with("vm.memory.util")
                    || i.key.starts_with("vm.memory.pused")
                    || i.key == "vm.memory.size[pused]")
                    .then_some(i.value)
                    .flatten()
            });
            let ping = self.items(id, &ids, Some("icmppingsec")).await?;
            latency = avg(&ping, &|i| i.value.map(|s| s * 1000.0));
        }
        let total = hosts.len() as u32;
        let known = available + unavailable;
        Ok(ZabbixDashboardSummary {
            server_id: id,
            total_hosts: total,
            available_hosts: available,
            unavailable_hosts: unavailable,
            problems_by_severity: by,
            active_problems: problems.len() as u32,
            network_throughput_bps: throughput,
            cpu_usage_pct: cpu,
            memory_usage_pct: memory,
            interface_traffic: traffic,
            network_latency_ms: latency,
            system_availability_pct: (known > 0).then(|| available as f64 / known as f64 * 100.0),
            refreshed_at: now_ms(),
        })
    }

    pub async fn metric_history(
        &self,
        id: i64,
        query: MetricHistoryQuery,
    ) -> AppResult<Vec<MetricSeries>> {
        check_ids(&query.host_ids, MAX_HISTORY_HOSTS, "Host-IDs")?;
        let (from, to) = range_secs(query.range, now_ms() / 1000)?;
        let trends = use_trends(from, to);
        let hosts = self
            .call(
                id,
                "host.get",
                json!({ "output": ["hostid", "name"], "hostids": query.host_ids }),
            )
            .await?;
        let names: HashMap<String, String> = hosts
            .as_array()
            .map(|a| {
                a.iter()
                    .map(|h| (str_of(h, "hostid"), str_of(h, "name")))
                    .collect()
            })
            .unwrap_or_default();
        let all = self.items(id, &query.host_ids, None).await?;
        let mut out = Vec::new();
        for host in &query.host_ids {
            let items: Vec<Item> = all
                .iter()
                .filter(|(h, _)| h == host)
                .map(|(_, i)| i.clone())
                .collect();
            for (label, unit, item, transform) in history_items(query.metric, &items) {
                let points: Vec<(i64, f64, f64, f64)> = if trends {
                    self.call(id, "trend.get", json!({ "output": ["itemid", "clock", "value_min", "value_avg", "value_max"], "itemids": [item.id], "time_from": from, "time_till": to, "limit": 100000 }))
                        .await?
                        .as_array()
                        .map(|a| a.iter().filter_map(|p| Some((int_of(p, "clock")? * 1000, num_of(p, "value_avg")?, num_of(p, "value_min")?, num_of(p, "value_max")?))).collect())
                        .unwrap_or_default()
                } else {
                    self.call(id, "history.get", json!({ "output": "extend", "history": item.value_type, "itemids": [item.id], "time_from": from, "time_till": to, "sortfield": "clock", "sortorder": "ASC", "limit": 100000 }))
                        .await?
                        .as_array()
                        .map(|a| a.iter().filter_map(|p| { let v = num_of(p, "value")?; Some((int_of(p, "clock")? * 1000, v, v, v)) }).collect())
                        .unwrap_or_default()
                };
                let mut sorted = points;
                sorted.sort_by_key(|p| p.0);
                let avg: Vec<(i64, f64)> =
                    sorted.iter().map(|p| (p.0, transform.apply(p.1))).collect();
                let (avg, downsampled) = downsample(&avg, MAX_POINTS);
                let (min, max) = if trends {
                    let lo: Vec<(i64, f64)> = sorted
                        .iter()
                        .map(|p| {
                            (
                                p.0,
                                transform.apply(if matches!(transform, Transform::Inverse) {
                                    p.3
                                } else {
                                    p.2
                                }),
                            )
                        })
                        .collect();
                    let hi: Vec<(i64, f64)> = sorted
                        .iter()
                        .map(|p| {
                            (
                                p.0,
                                transform.apply(if matches!(transform, Transform::Inverse) {
                                    p.2
                                } else {
                                    p.3
                                }),
                            )
                        })
                        .collect();
                    (downsample(&lo, MAX_POINTS).0, downsample(&hi, MAX_POINTS).0)
                } else {
                    (Vec::new(), Vec::new())
                };
                out.push(MetricSeries {
                    host_id: host.clone(),
                    host: names.get(host).cloned().unwrap_or_default(),
                    label,
                    unit,
                    source: if trends { "trend" } else { "history" }.into(),
                    points: avg,
                    min,
                    max,
                    downsampled,
                });
            }
        }
        Ok(out)
    }

    async fn trigger_details(
        &self,
        id: i64,
        trigger_ids: Vec<String>,
    ) -> AppResult<HashMap<String, Value>> {
        if trigger_ids.is_empty() {
            return Ok(HashMap::new());
        }
        let v = self
            .call(id, "trigger.get", json!({ "triggerids": trigger_ids, "output": ["triggerid", "expression", "manual_close", "opdata"], "expandExpression": true, "selectHosts": ["hostid", "name"] }))
            .await?;
        Ok(v.as_array()
            .map(|a| {
                a.iter()
                    .map(|t| (str_of(t, "triggerid"), t.clone()))
                    .collect()
            })
            .unwrap_or_default())
    }

    async fn alerts_of(&self, id: i64, event_ids: Vec<String>) -> HashMap<String, Vec<AlertInfo>> {
        if event_ids.is_empty() {
            return HashMap::new();
        }
        let mut out: HashMap<String, Vec<AlertInfo>> = HashMap::new();
        // a token without rights for alert.get still sees the problems
        if let Ok(v) = self
            .call(id, "alert.get", json!({ "eventids": event_ids, "output": ["eventid", "clock", "esc_step", "sendto", "status", "error"], "selectMediatypes": ["name"] }))
            .await
        {
            for a in v.as_array().cloned().unwrap_or_default() {
                out.entry(str_of(&a, "eventid")).or_default().push(parse_alert(&a));
            }
        }
        out
    }

    pub async fn problems(&self, id: i64, filter: ProblemFilter) -> AppResult<Vec<ZabbixProblem>> {
        let mut params = json!({ "output": "extend", "selectAcknowledges": "extend", "recent": false, "sortfield": ["eventid"], "sortorder": "DESC", "limit": 1000 });
        if let Some(min) = filter.min_severity.filter(|m| *m > 0) {
            params["severities"] = json!((min.min(5)..=5).collect::<Vec<u8>>());
        }
        if let Some(h) = filter.host_id {
            check_ids(std::slice::from_ref(&h), 1, "Host-ID")?;
            params["hostids"] = json!([h]);
        }
        if filter.unacknowledged_only {
            params["acknowledged"] = json!(false);
        }
        let raw = self
            .call(id, "problem.get", params)
            .await?
            .as_array()
            .cloned()
            .unwrap_or_default();
        let triggers = self
            .trigger_details(id, raw.iter().map(|p| str_of(p, "objectid")).collect())
            .await?;
        let alerts = self
            .alerts_of(id, raw.iter().map(|p| str_of(p, "eventid")).collect())
            .await;
        let problems: Vec<ZabbixProblem> = raw
            .iter()
            .map(|p| parse_problem(p, &triggers, &alerts, &HashMap::new()))
            .collect();
        self.bridge(id, &problems)?;
        Ok(problems)
    }

    /// New problems from High up reach the activity feed once per event id.
    fn bridge(&self, id: i64, problems: &[ZabbixProblem]) -> AppResult<()> {
        let candidates: Vec<&ZabbixProblem> = problems
            .iter()
            .filter(|p| p.severity >= ALERT_MIN_SEVERITY && p.r_clock.is_none())
            .collect();
        if candidates.is_empty() {
            return Ok(());
        }
        let ids: Vec<String> = candidates.iter().map(|p| p.event_id.clone()).collect();
        let seen = self.storage.zabbix_seen(id, &ids)?;
        let server = self
            .storage
            .zabbix_server(id)
            .map(|s| s.name)
            .unwrap_or_default();
        for p in candidates
            .into_iter()
            .filter(|p| !seen.contains(&p.event_id))
        {
            self.storage.zabbix_mark_seen(id, &p.event_id)?;
            self.record(NewEvent {
                kind: "monitoring_alert",
                severity: Severity::Error,
                title: format!(
                    "{}: {}",
                    p.host_name.clone().unwrap_or_else(|| "Zabbix".into()),
                    p.name
                ),
                detail: Some(format!("{server} · Schweregrad {}", p.severity)),
                source: "zabbix".into(),
            });
        }
        Ok(())
    }

    pub async fn problem_history(
        &self,
        id: i64,
        range: TimeRange,
        host_id: Option<String>,
        min_severity: Option<u8>,
    ) -> AppResult<Vec<ZabbixProblem>> {
        let (from, to) = range_secs(range, now_ms() / 1000)?;
        let mut params = json!({ "output": "extend", "source": 0, "object": 0, "value": 1, "time_from": from, "time_till": to, "selectAcknowledges": "extend", "selectHosts": ["hostid", "name"], "sortfield": ["clock", "eventid"], "sortorder": "DESC", "limit": 1000 });
        if let Some(h) = host_id {
            check_ids(std::slice::from_ref(&h), 1, "Host-ID")?;
            params["hostids"] = json!([h]);
        }
        if let Some(min) = min_severity.filter(|m| *m > 0) {
            params["severities"] = json!((min.min(5)..=5).collect::<Vec<u8>>());
        }
        let raw = self
            .call(id, "event.get", params)
            .await?
            .as_array()
            .cloned()
            .unwrap_or_default();
        let r_ids: Vec<String> = raw
            .iter()
            .map(|e| str_of(e, "r_eventid"))
            .filter(|r| !r.is_empty() && r != "0")
            .collect();
        let mut resolved = HashMap::new();
        if !r_ids.is_empty() {
            let r = self
                .call(
                    id,
                    "event.get",
                    json!({ "eventids": r_ids, "output": ["eventid", "clock"] }),
                )
                .await?;
            for e in r.as_array().cloned().unwrap_or_default() {
                if let Some(c) = int_of(&e, "clock") {
                    resolved.insert(str_of(&e, "eventid"), c * 1000);
                }
            }
        }
        let triggers = self
            .trigger_details(
                id,
                raw.iter()
                    .map(|p| str_of(p, "objectid"))
                    .collect::<HashSet<_>>()
                    .into_iter()
                    .collect(),
            )
            .await?;
        Ok(raw
            .iter()
            .map(|p| parse_problem(p, &triggers, &HashMap::new(), &resolved))
            .collect())
    }

    pub async fn acknowledge(
        &self,
        id: i64,
        request: AcknowledgeRequest,
    ) -> AppResult<Vec<ZabbixProblem>> {
        check_ids(&request.event_ids, 100, "Ereignis-IDs")?;
        let message = request.message.trim();
        if message.chars().count() > 2048 || message.chars().any(|c| c.is_control() && c != '\n') {
            return Err(AppError::invalid(
                "Kommentar zu lang oder mit Steuerzeichen",
            ));
        }
        let mut action = 2;
        if !message.is_empty() {
            action |= 4;
        }
        if request.close {
            action |= 1;
        }
        let mut params = json!({ "eventids": request.event_ids, "action": action });
        if !message.is_empty() {
            params["message"] = json!(message);
        }
        if let Some(s) = request.change_severity {
            if s > 5 {
                return Err(AppError::invalid("Schweregrad 0 bis 5"));
            }
            params["action"] = json!(action | 8);
            params["severity"] = json!(s);
        }
        self.call(id, "event.acknowledge", params).await.map_err(|e| {
            if e.code == ErrorCode::PermissionDenied {
                AppError::new(ErrorCode::PermissionDenied, "Dieser Zabbix-Zugang darf Probleme nicht quittieren (Rechte für event.acknowledge fehlen).")
            } else if request.close && e.message.to_ascii_lowercase().contains("cannot be closed") {
                AppError::new(ErrorCode::RemoteError, "Der Trigger erlaubt kein manuelles Schließen.")
            } else {
                e
            }
        })?;
        let raw = self
            .call(id, "problem.get", json!({ "eventids": request.event_ids, "output": "extend", "selectAcknowledges": "extend", "recent": true }))
            .await?
            .as_array()
            .cloned()
            .unwrap_or_default();
        let triggers = self
            .trigger_details(id, raw.iter().map(|p| str_of(p, "objectid")).collect())
            .await?;
        Ok(raw
            .iter()
            .map(|p| parse_problem(p, &triggers, &HashMap::new(), &HashMap::new()))
            .collect())
    }

    pub async fn integrations(&self, id: i64) -> AppResult<ZabbixIntegrations> {
        let mut note = None;
        let media = match self
            .call(
                id,
                "mediatype.get",
                json!({ "output": ["mediatypeid", "name", "type", "status"] }),
            )
            .await
        {
            Ok(v) => v
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|m| MediaTypeInfo {
                            id: str_of(m, "mediatypeid"),
                            name: str_of(m, "name"),
                            kind: match str_of(m, "type").as_str() {
                                "0" => "email",
                                "1" => "script",
                                "2" => "sms",
                                "4" => "webhook",
                                _ => "other",
                            }
                            .into(),
                            enabled: str_of(m, "status") == "0",
                        })
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) if matches!(e.code, ErrorCode::PermissionDenied | ErrorCode::RemoteError) => {
                note = Some(
                    "Zabbix-Admin-Rechte erforderlich, um Medientypen und Aktionen zu sehen."
                        .to_owned(),
                );
                Vec::new()
            }
            Err(e) => return Err(e),
        };
        let actions = match self
            .call(
                id,
                "action.get",
                json!({ "output": ["actionid", "name", "status", "eventsource"] }),
            )
            .await
        {
            Ok(v) => v
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|x| ActionInfo {
                            id: str_of(x, "actionid"),
                            name: str_of(x, "name"),
                            enabled: str_of(x, "status") == "0",
                            event_source: match str_of(x, "eventsource").as_str() {
                                "0" => "trigger",
                                "1" => "discovery",
                                "2" => "autoregistration",
                                "3" => "internal",
                                "4" => "service",
                                _ => "other",
                            }
                            .into(),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) if matches!(e.code, ErrorCode::PermissionDenied | ErrorCode::RemoteError) => {
                note.get_or_insert_with(|| {
                    "Zabbix-Admin-Rechte erforderlich, um Medientypen und Aktionen zu sehen."
                        .to_owned()
                });
                Vec::new()
            }
            Err(e) => return Err(e),
        };
        Ok(ZabbixIntegrations {
            media_types: media,
            actions,
            permission_note: note,
        })
    }

    /// Ends every login session (the app is closing).
    /// Hosts (refreshes the cache), the highest open problem severity per host and the host links
    /// of all maps the user may read (cached for offline use). A failing `map.get` is not fatal.
    pub async fn topology_data(&self, id: i64) -> AppResult<ZabbixTopology> {
        let hosts = self.hosts(id, None).await?;
        let mut severities: HashMap<String, u8> = HashMap::new();
        for p in self
            .problems(id, ProblemFilter::default())
            .await?
            .into_iter()
            .filter(|p| p.r_clock.is_none())
        {
            if let Some(h) = p.host_id {
                let e = severities.entry(h).or_default();
                *e = (*e).max(p.severity);
            }
        }
        let mut notes = Vec::new();
        let links = match self
            .call(
                id,
                "map.get",
                json!({
                    "output": ["sysmapid", "name"],
                    "selectSelements": ["selementid", "elementtype", "elements"],
                    "selectLinks": ["linkid", "selementid1", "selementid2"],
                    "limit": 500,
                }),
            )
            .await
        {
            Ok(maps) => {
                let links = parse_map_links(&maps);
                self.storage.zabbix_cache_links(id, &links)?;
                links
            }
            Err(e) => {
                notes.push(format!("Zabbix-Maps: {}", e.message));
                self.storage.zabbix_cached_links(id)?
            }
        };
        Ok(ZabbixTopology {
            hosts,
            severities,
            links,
            notes,
        })
    }

    pub async fn shutdown(&self) {
        let ids: Vec<i64> = self
            .clients
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .keys()
            .copied()
            .collect();
        for id in ids {
            self.disconnect(id).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::secrets::MemorySecretStore;
    use crate::services::testing::Recorder;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn ranges_switch_to_trends_after_48_hours() {
        let now = 1_000_000_000;
        let (f, t) = range_secs(TimeRange::Last24h, now).unwrap();
        assert!(!use_trends(f, t));
        let (f, t) = range_secs(TimeRange::Last7d, now).unwrap();
        assert!(use_trends(f, t));
        assert!(range_secs(
            TimeRange::Custom {
                from_ts: 10,
                to_ts: 5
            },
            now
        )
        .is_err());
        assert!(range_secs(
            TimeRange::Custom {
                from_ts: 0,
                to_ts: 400 * 86_400
            },
            now
        )
        .is_err());
        let (f, t) = range_secs(
            TimeRange::Custom {
                from_ts: 100,
                to_ts: 100 + 49 * 3600,
            },
            now,
        )
        .unwrap();
        assert!(use_trends(f, t));
    }

    #[test]
    fn downsamples_by_averaging() {
        let pts: Vec<(i64, f64)> = (0..10).map(|i| (i, i as f64)).collect();
        let (out, cut) = downsample(&pts, 5);
        assert!(cut);
        assert_eq!(out, [(1, 0.5), (3, 2.5), (5, 4.5), (7, 6.5), (9, 8.5)]);
        assert!(!downsample(&pts, 100).1);
    }

    #[test]
    fn severities_and_escalations_are_read() {
        let p = json!({"eventid":"77","objectid":"13","name":"Disk full","severity":"4","clock":"1710000000","r_clock":"0","acknowledged":"1",
            "acknowledges":[{"clock":"1710000100","message":"schaue","action":"6","username":"admin"}]});
        let triggers = HashMap::from([(
            "13".to_owned(),
            json!({"triggerid":"13","expression":"last(/srv/vfs.fs.size[/,pused])>90","manual_close":"1","hosts":[{"hostid":"10084","name":"srv"}]}),
        )]);
        let alerts = HashMap::from([(
            "77".to_owned(),
            vec![parse_alert(
                &json!({"clock":"1710000005","esc_step":"2","sendto":"ops@example.com","status":"2","error":"SMTP","mediatypes":[{"name":"Email"}]}),
            )],
        )]);
        let problem = parse_problem(&p, &triggers, &alerts, &HashMap::new());
        assert_eq!(problem.severity, 4);
        assert_eq!(problem.clock, 1_710_000_000_000);
        assert_eq!(problem.r_clock, None);
        assert_eq!(problem.host_name.as_deref(), Some("srv"));
        assert!(problem.manual_close && problem.acknowledged);
        assert_eq!(problem.acknowledges[0].actions, ["quittiert", "Nachricht"]);
        assert_eq!(problem.alerts[0].status, "failed");
        assert_eq!(problem.alerts[0].step, 2);
        assert_eq!(problem.alerts[0].media_type.as_deref(), Some("Email"));
    }

    #[test]
    fn picks_history_items_per_metric() {
        let item = |key: &str, v: f64| Item {
            id: key.into(),
            value_type: 0,
            key: key.into(),
            name: key.into(),
            value: Some(v),
            units: String::new(),
            clock: None,
        };
        let items = vec![
            item("net.if.in[eth0]", 10.0),
            item("net.if.out[eth0]", 5.0),
            item("net.if.in[eth1]", 100.0),
            item("net.if.out[eth1]", 50.0),
            item("system.cpu.util[,idle]", 80.0),
            item("icmppingsec", 0.01),
        ];
        let t = history_items(MetricKind::Throughput, &items);
        assert_eq!(
            t.iter().map(|x| x.0.as_str()).collect::<Vec<_>>(),
            ["In eth1", "Out eth1"]
        );
        let cpu = history_items(MetricKind::Cpu, &items);
        assert_eq!(cpu[0].3.apply(80.0), 20.0);
        assert_eq!(
            history_items(MetricKind::Latency, &items)[0].3.apply(0.01),
            10.0
        );
        assert!(history_items(MetricKind::Memory, &items).is_empty());
    }

    type Handler = Arc<dyn Fn(&str, &Value, Option<String>) -> Value + Send + Sync>;

    /// A local HTTP server that answers JSON-RPC like Zabbix (one request per connection).
    async fn mock(handler: Handler) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    break;
                };
                let handler = handler.clone();
                tokio::spawn(async move {
                    let mut buf = Vec::new();
                    let mut chunk = [0u8; 8192];
                    let (head_end, length) = loop {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            return;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&buf[..pos]).to_ascii_lowercase();
                            let len = head
                                .lines()
                                .find_map(|l| {
                                    l.strip_prefix("content-length:")
                                        .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                                })
                                .unwrap_or(0);
                            break (pos + 4, len);
                        }
                    };
                    while buf.len() < head_end + length {
                        let n = socket.read(&mut chunk).await.unwrap_or(0);
                        if n == 0 {
                            break;
                        }
                        buf.extend_from_slice(&chunk[..n]);
                    }
                    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
                    let bearer = head.lines().find_map(|l| {
                        let lower = l.to_ascii_lowercase();
                        lower.starts_with("authorization:").then(|| {
                            l["authorization:".len()..]
                                .trim()
                                .trim_start_matches("Bearer ")
                                .to_owned()
                        })
                    });
                    let body: Value =
                        serde_json::from_slice(&buf[head_end..]).unwrap_or(Value::Null);
                    let method = body["method"].as_str().unwrap_or("").to_owned();
                    let auth = bearer.or_else(|| body["auth"].as_str().map(str::to_owned));
                    let answer = handler(&method, &body["params"], auth);
                    let text = if answer.get("http500").is_some() {
                        "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned()
                    } else {
                        let json = serde_json::to_string(&answer).unwrap();
                        format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{json}", json.len())
                    };
                    let _ = socket.write_all(text.as_bytes()).await;
                });
            }
        });
        format!("http://{addr}/zabbix")
    }

    fn ok(result: Value) -> Value {
        json!({ "jsonrpc": "2.0", "result": result, "id": 1 })
    }

    fn err(data: &str) -> Value {
        json!({ "jsonrpc": "2.0", "error": { "code": -32500, "message": "Application error.", "data": data }, "id": 1 })
    }

    /// A Zabbix 7.0 that wants the token `T0K3N` as bearer.
    fn zabbix7() -> Handler {
        Arc::new(|method: &str, params: &Value, auth: Option<String>| {
            if method == "apiinfo.version" {
                return if auth.is_none() {
                    ok(json!("7.0.5"))
                } else {
                    err("auth not allowed")
                };
            }
            if auth.as_deref() != Some("T0K3N") {
                return json!({"jsonrpc":"2.0","error":{"code":-32602,"message":"Invalid params.","data":"Not authorized."},"id":1});
            }
            match method {
                "host.get" if params.get("hostids").is_some() => {
                    ok(json!([{"hostid":"10084","name":"Core Switch"}]))
                }
                "host.get" => ok(json!([
                    {"hostid":"10084","host":"core-sw","name":"Core Switch","status":"0",
                     "hostgroups":[{"groupid":"7","name":"Switches"}],"parentTemplates":[{"templateid":"1","name":"Generic by SNMP"}],
                     "inventory":[],
                     "interfaces":[{"interfaceid":"1","type":"2","main":"1","ip":"10.0.0.2","dns":"","port":"161","available":"1","details":{"version":"2","community":"secretcommunity"}}]},
                    {"hostid":"10085","host":"srv","name":"Server","status":"0","hostgroups":[],"parentTemplates":[],
                     "interfaces":[{"interfaceid":"2","type":"1","main":"1","ip":"10.0.0.9","dns":"","port":"10050","available":"2"}]}
                ])),
                "item.get" => {
                    let all = json!([
                        {"itemid":"1","hostid":"10084","name":"CPU","key_":"system.cpu.util","lastvalue":"25","lastclock":"1710000000","units":"%","value_type":"0"},
                        {"itemid":"2","hostid":"10084","name":"In","key_":"net.if.in[ifHCInOctets.1]","lastvalue":"1000","lastclock":"1710000000","units":"bps","value_type":"3"},
                        {"itemid":"3","hostid":"10084","name":"Ping","key_":"icmppingsec","lastvalue":"0.002","lastclock":"1710000000","units":"s","value_type":"0"}
                    ]);
                    let prefix = params["search"]["key_"].as_str().unwrap_or("");
                    let items: Vec<Value> = all
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|i| i["key_"].as_str().unwrap().starts_with(prefix))
                        .cloned()
                        .collect();
                    ok(json!(items))
                }
                "history.get" => ok(
                    json!([{"itemid":"1","clock":"1710000000","value":"20"},{"itemid":"1","clock":"1710000060","value":"30"}]),
                ),
                "trend.get" => ok(
                    json!([{"itemid":"1","clock":"1710000000","value_min":"10","value_avg":"20","value_max":"40"}]),
                ),
                "problem.get" if params.get("eventids").is_some() => ok(
                    json!([{"eventid":"501","objectid":"13","name":"Link down","severity":"5","clock":"1710000000","acknowledged":"1","acknowledges":[{"clock":"1710000300","message":"ok","action":"6","username":"admin"}]}]),
                ),
                "problem.get" => ok(json!([
                    {"eventid":"501","objectid":"13","name":"Link down","severity":"5","clock":"1710000000","acknowledged":"0","acknowledges":[]},
                    {"eventid":"502","objectid":"14","name":"High CPU","severity":"2","clock":"1710000100","acknowledged":"0","acknowledges":[]}
                ])),
                "trigger.get" => ok(
                    json!([{"triggerid":"13","expression":"last(/core-sw/net.if.status[1])=2","manual_close":"0","hosts":[{"hostid":"10084","name":"Core Switch"}]}]),
                ),
                "alert.get" => err("No permissions to referred object or it does not exist!"),
                "event.acknowledge" => ok(json!({"eventids":[501]})),
                "mediatype.get" | "action.get" => {
                    err("No permissions to referred object or it does not exist!")
                }
                "hostgroup.get" => ok(json!([{"groupid":"7","name":"Switches","hosts":"1"}])),
                "template.get" => {
                    ok(json!([{"templateid":"1","name":"Generic by SNMP","hosts":"1"}]))
                }
                "drule.get" => ok(
                    json!([{"druleid":"1","name":"LAN","iprange":"10.0.0.1-254","delay":"1h","status":"0"}]),
                ),
                "dhost.get" => ok(
                    json!([{"dhostid":"3","druleid":"1","status":"0","lastup":"1710000000","lastdown":"0","dservices":[{"ip":"10.0.0.33"}]}]),
                ),
                "map.get" => ok(json!([{"sysmapid":"1","name":"Office","selements":[
                    {"selementid":"1","elementtype":"0","elements":[{"hostid":"10084"}]},
                    {"selementid":"2","elementtype":"0","elements":[{"hostid":"10085"}]}],
                    "links":[{"linkid":"1","selementid1":"1","selementid2":"2"}]}])),
                _ => err("unknown method"),
            }
        })
    }

    fn service() -> (
        ZabbixService,
        Arc<MemorySecretStore>,
        Arc<Recorder>,
        Arc<Storage>,
    ) {
        let recorder = Arc::new(Recorder::default());
        let storage = Arc::new(Storage::open_in_memory().unwrap());
        let secrets = Arc::new(MemorySecretStore::default());
        let events = EventLog::new(storage.clone(), recorder.clone());
        (
            ZabbixService::new(storage.clone(), secrets.clone(), events),
            secrets,
            recorder,
            storage,
        )
    }

    fn draft(url: &str) -> ZabbixServerDraft {
        ZabbixServerDraft {
            id: None,
            name: "Lab".into(),
            url: url.into(),
            auth_mode: AuthMode::Token,
            username: None,
            allow_insecure_tls: false,
            enabled: true,
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn topology_data_has_severities_and_map_links_and_caches_them() {
        let url = mock(zabbix7()).await;
        let (svc, _, _, storage) = service();
        let server = svc.save(&draft(&url), Some(Secret::new("T0K3N"))).unwrap();
        let t = svc.topology_data(server.id).await.unwrap();
        assert_eq!(t.hosts.len(), 2);
        assert_eq!(t.severities.get("10084"), Some(&5));
        assert_eq!(
            t.links,
            [MapLink {
                host_a: "10084".into(),
                host_b: "10085".into(),
                map: "Office".into()
            }]
        );
        assert!(t.notes.is_empty());
        assert_eq!(storage.zabbix_cached_links(server.id).unwrap().len(), 1);
        assert_eq!(
            storage.zabbix_cached_ips(server.id).unwrap().get("10084"),
            Some(&vec!["10.0.0.2".to_string()])
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn connects_reads_hosts_metrics_discovery_and_never_stores_the_token() {
        let url = mock(zabbix7()).await;
        let (svc, secrets, recorder, storage) = service();
        assert!(
            svc.save(&draft(&url), None).is_err(),
            "a new server needs its secret"
        );
        let server = svc.save(&draft(&url), Some(Secret::new("T0K3N"))).unwrap();
        assert!(server.has_secret);
        assert!(server.api_endpoint.ends_with("/zabbix/api_jsonrpc.php"));
        assert_eq!(secrets.keys(), [zabbix_key(server.id)]);
        let status = svc.test(server.id).await.unwrap();
        assert!(status.ok, "{:?}", status.error);
        assert_eq!(status.version.as_deref(), Some("7.0.5"));
        assert!(status.insecure, "plain http is named");
        assert_eq!(
            storage.zabbix_server(server.id).unwrap().last_status,
            "warning"
        );
        assert!(recorder
            .events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.kind == "zabbix_connected"));

        let hosts = svc.hosts(server.id, None).await.unwrap();
        assert_eq!(hosts.len(), 2);
        assert_eq!(
            hosts[0].interfaces[0]
                .snmp
                .as_ref()
                .unwrap()
                .community_masked
                .as_deref(),
            Some("se***")
        );
        assert_eq!(hosts[1].available, "unavailable");
        let metrics = svc.host_metrics(server.id, "10084".into()).await.unwrap();
        assert_eq!(
            metrics
                .metrics
                .iter()
                .find(|m| m.key == "cpu")
                .unwrap()
                .value,
            Some(25.0)
        );
        let disc = svc.discovery(server.id).await.unwrap();
        assert_eq!(disc.rules[0].ip_range, "10.0.0.1-254");
        assert_eq!(disc.discovered[0].ip.as_deref(), Some("10.0.0.33"));
        assert_eq!(
            disc.segments
                .iter()
                .map(|s| s.name.as_str())
                .collect::<Vec<_>>(),
            ["10.0.0.0/24"]
        );

        // the token is nowhere in SQLite
        let dump: String = {
            let conn = storage.conn();
            let mut stmt = conn.prepare("SELECT * FROM zabbix_servers").unwrap();
            let n = stmt.column_count();
            stmt.query_map([], |r| {
                Ok((0..n)
                    .map(|i| format!("{:?}", r.get_ref(i).unwrap()))
                    .collect::<Vec<_>>()
                    .join("|"))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect::<Vec<_>>()
            .join("\n")
        };
        assert!(!dump.contains("T0K3N"));
        let cache: String = storage
            .conn()
            .query_row(
                "SELECT group_concat(snmp_json) FROM zabbix_host_cache",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!cache.contains("secretcommunity"));
        assert_eq!(storage.zabbix_cached_hosts().unwrap().len(), 2);

        svc.delete(server.id).await.unwrap();
        assert!(
            secrets.keys().is_empty(),
            "the keychain entry goes with the server"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_wrong_token_and_a_broken_server_fail_clearly() {
        let url = mock(zabbix7()).await;
        let (svc, _, recorder, _) = service();
        let server = svc.save(&draft(&url), Some(Secret::new("wrong"))).unwrap();
        let status = svc.test(server.id).await.unwrap();
        assert!(!status.ok);
        assert!(status.error.unwrap().contains("Not authorized"));
        assert!(recorder
            .events
            .lock()
            .unwrap()
            .iter()
            .any(|e| e.kind == "zabbix_error"));
        let broken = mock(Arc::new(
            |_: &str, _: &Value, _: Option<String>| json!({"http500": true}),
        ))
        .await;
        let b = svc.save(&draft(&broken), Some(Secret::new("x"))).unwrap();
        let e = svc.hosts(b.id, None).await.unwrap_err();
        assert_eq!(e.code, ErrorCode::NetworkError);
        assert!(e.message.contains("500"));
        // nothing listens here
        let gone = svc
            .save(&draft("http://127.0.0.1:1/zabbix"), Some(Secret::new("x")))
            .unwrap();
        assert!(!svc.test(gone.id).await.unwrap().ok);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn zabbix_6_0_takes_the_token_in_the_body_and_logins_work() {
        let handler: Handler = Arc::new(|method: &str, params: &Value, auth: Option<String>| {
            match method {
                "apiinfo.version" => ok(json!("6.0.30")),
                "user.login" if params["username"] == "admin" && params["password"] == "pw" => {
                    ok(json!("SESSION1"))
                }
                "user.login" => {
                    err("Incorrect user name or password or account is temporarily blocked.")
                }
                "user.logout" => ok(json!(true)),
                _ if auth.as_deref() == Some("SESSION1") => ok(json!([])),
                _ => {
                    json!({"jsonrpc":"2.0","error":{"code":-32602,"message":"Invalid params.","data":"Session terminated, re-login, please."},"id":1})
                }
            }
        });
        let url = mock(handler).await;
        let (svc, _, _, _) = service();
        let mut d = draft(&url);
        d.auth_mode = AuthMode::Credentials;
        d.username = Some("admin".into());
        let server = svc.save(&d, Some(Secret::new("pw"))).unwrap();
        let status = svc.test(server.id).await.unwrap();
        assert!(status.ok, "{:?}", status.error);
        assert_eq!(status.version.as_deref(), Some("6.0.30"));
        let wrong = svc
            .save(
                &ZabbixServerDraft {
                    id: Some(server.id),
                    ..d.clone()
                },
                Some(Secret::new("nope")),
            )
            .unwrap();
        let s = svc.test(wrong.id).await.unwrap();
        assert!(!s.ok);
        assert!(s.error.unwrap().contains("Incorrect"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn dashboard_history_problems_acknowledge_and_alerts_once() {
        let url = mock(zabbix7()).await;
        let (svc, _, recorder, _) = service();
        let server = svc.save(&draft(&url), Some(Secret::new("T0K3N"))).unwrap();
        let d = svc.dashboard(server.id).await.unwrap();
        assert_eq!(
            (d.total_hosts, d.available_hosts, d.unavailable_hosts),
            (2, 1, 1)
        );
        assert_eq!(d.problems_by_severity[5], 1);
        assert_eq!(d.cpu_usage_pct, Some(25.0));
        assert_eq!(d.system_availability_pct, Some(50.0));
        assert!((d.network_latency_ms.unwrap() - 2.0).abs() < 1e-9);
        // a second poll reports the disaster only once
        svc.problems(server.id, ProblemFilter::default())
            .await
            .unwrap();
        let alerts = recorder
            .events
            .lock()
            .unwrap()
            .iter()
            .filter(|e| e.kind == "monitoring_alert")
            .count();
        assert_eq!(alerts, 1);

        let h = svc
            .metric_history(
                server.id,
                MetricHistoryQuery {
                    host_ids: vec!["10084".into()],
                    metric: MetricKind::Cpu,
                    range: TimeRange::Last1h,
                },
            )
            .await
            .unwrap();
        assert_eq!(h[0].source, "history");
        assert_eq!(
            h[0].points,
            [(1_710_000_000_000, 20.0), (1_710_000_060_000, 30.0)]
        );
        let t = svc
            .metric_history(
                server.id,
                MetricHistoryQuery {
                    host_ids: vec!["10084".into()],
                    metric: MetricKind::Cpu,
                    range: TimeRange::Last30d,
                },
            )
            .await
            .unwrap();
        assert_eq!((t[0].source.as_str(), t[0].max[0].1), ("trend", 40.0));
        assert!(svc
            .metric_history(
                server.id,
                MetricHistoryQuery {
                    host_ids: vec!["1; drop".into()],
                    metric: MetricKind::Cpu,
                    range: TimeRange::Last1h
                }
            )
            .await
            .is_err());

        let acked = svc
            .acknowledge(
                server.id,
                AcknowledgeRequest {
                    event_ids: vec!["501".into()],
                    message: "schaue".into(),
                    close: false,
                    change_severity: None,
                },
            )
            .await
            .unwrap();
        assert!(acked[0].acknowledged);
        let integ = svc.integrations(server.id).await.unwrap();
        assert!(integ.permission_note.is_some());
        assert!(integ.media_types.is_empty());
    }
}
