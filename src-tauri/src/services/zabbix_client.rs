//! The Zabbix JSON-RPC client and the pure mappings of Zabbix answers, free of Tauri.
//!
//! Requests go out from Rust only (reqwest, rustls with the OS trust store). Since Zabbix 6.4 the
//! token travels in `Authorization: Bearer`, before that in the `auth` member of the request.
//! `apiinfo.version` and `user.login` are always sent without authentication.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::zabbix::{SnmpDetails, ZabbixHost, ZabbixInterface, ZabbixMetric};
use crate::services::secrets::Secret;
use serde_json::{json, Value};
use std::time::Duration;

pub const ENDPOINT: &str = "api_jsonrpc.php";
pub const TIMEOUT: Duration = Duration::from_secs(15);
/// An answer of Zabbix larger than this is refused.
pub const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;

/// `https://zabbix.local` → (`https://zabbix.local`, `https://zabbix.local/api_jsonrpc.php`).
/// Only http(s), no user or password in the URL, no query or fragment.
pub fn normalize_url(input: &str) -> AppResult<(String, String)> {
    let raw = input.trim();
    if raw.is_empty()
        || raw.len() > 2048
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(AppError::invalid("ungültige URL"));
    }
    let url =
        reqwest::Url::parse(raw).map_err(|e| AppError::invalid(format!("ungültige URL: {e}")))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(AppError::invalid("nur http:// oder https://"));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::invalid(
            "keine Zugangsdaten in der URL – Token oder Passwort gehören in das eigene Feld",
        ));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(AppError::invalid(
            "die URL darf keine Abfrage (?…) oder # enthalten",
        ));
    }
    if url.host_str().is_none() {
        return Err(AppError::invalid("die URL braucht einen Host"));
    }
    let mut text = url.as_str().trim_end_matches('/').to_owned();
    if let Some(stripped) = text.strip_suffix(&format!("/{ENDPOINT}")) {
        text = stripped.to_owned();
    }
    let endpoint = format!("{text}/{ENDPOINT}");
    Ok((text, endpoint))
}

/// `7.0.5` → (7, 0).
pub fn parse_version(v: &str) -> (u32, u32) {
    let mut parts = v.trim().split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0))
}

/// Zabbix 6.4 and later take the token in the `Authorization` header.
pub fn uses_bearer(version: &str) -> bool {
    parse_version(version) >= (6, 4)
}

/// A JSON-RPC answer: its `result`, or the error as `AppError` (never with a secret in it).
pub fn parse_response(body: &Value) -> AppResult<Value> {
    if let Some(err) = body.get("error") {
        let code = err.get("code").and_then(Value::as_i64).unwrap_or(0);
        let message = err.get("message").and_then(Value::as_str).unwrap_or("");
        let data = err.get("data").and_then(Value::as_str).unwrap_or("");
        let text = format!("{message} {data}").trim().to_owned();
        let lower = text.to_ascii_lowercase();
        let kind = if lower.contains("not authori")
            || lower.contains("session terminated")
            || lower.contains("incorrect user name or password")
            || lower.contains("api token expired")
            || lower.contains("invalid token")
        {
            ErrorCode::AuthFailed
        } else if lower.contains("no permissions") || lower.contains("permission denied") {
            ErrorCode::PermissionDenied
        } else {
            ErrorCode::RemoteError
        };
        return Err(AppError::new(kind, format!("{text} ({code})")));
    }
    body.get("result")
        .cloned()
        .ok_or_else(|| AppError::new(ErrorCode::RemoteError, "Antwort ohne result"))
}

fn http_error(e: &reqwest::Error) -> AppError {
    let mut chain = e.to_string();
    let mut source = std::error::Error::source(e);
    while let Some(s) = source {
        chain.push_str(": ");
        chain.push_str(&s.to_string());
        source = s.source();
    }
    let lower = chain.to_ascii_lowercase();
    let code =
        if lower.contains("certificate") || lower.contains("tls") || lower.contains("handshake") {
            ErrorCode::TlsError
        } else {
            ErrorCode::NetworkError
        };
    let message = if e.is_timeout() {
        format!("keine Antwort innerhalb von {} s", TIMEOUT.as_secs())
    } else {
        chain.chars().take(300).collect()
    };
    AppError::new(code, message)
}

/// A connection to one Zabbix server.
pub struct ZabbixClient {
    http: reqwest::Client,
    endpoint: String,
    /// Known after `apiinfo.version`.
    pub version: Option<String>,
    auth: Option<Secret>,
}

impl ZabbixClient {
    pub fn new(endpoint: &str, allow_insecure_tls: bool) -> AppResult<Self> {
        let http = reqwest::Client::builder()
            .timeout(TIMEOUT)
            .connect_timeout(Duration::from_secs(10))
            .tls_danger_accept_invalid_certs(allow_insecure_tls)
            .redirect(reqwest::redirect::Policy::limited(3))
            .user_agent("NetworkCommander")
            .build()
            .map_err(|e| AppError::new(ErrorCode::NetworkError, e.to_string()))?;
        Ok(Self {
            http,
            endpoint: endpoint.to_owned(),
            version: None,
            auth: None,
        })
    }

    pub fn set_auth(&mut self, token: Option<Secret>) {
        self.auth = token;
    }

    async fn post(&self, method: &str, params: Value, with_auth: bool) -> AppResult<Value> {
        let mut body = json!({ "jsonrpc": "2.0", "method": method, "params": params, "id": 1 });
        let mut request = self
            .http
            .post(&self.endpoint)
            .header("Content-Type", "application/json-rpc");
        if with_auth {
            if let Some(auth) = &self.auth {
                let bearer = self.version.as_deref().is_some_and(uses_bearer);
                if bearer {
                    request = request.bearer_auth(auth.expose());
                } else {
                    body["auth"] = Value::String(auth.expose().to_owned());
                }
            }
        }
        let response = request
            .json(&body)
            .send()
            .await
            .map_err(|e| http_error(&e))?;
        let status = response.status();
        if !status.is_success() {
            return Err(AppError::new(
                ErrorCode::NetworkError,
                format!("HTTP {status}"),
            ));
        }
        if response
            .content_length()
            .is_some_and(|l| l as usize > MAX_RESPONSE_BYTES)
        {
            return Err(AppError::new(ErrorCode::RemoteError, "Antwort zu groß"));
        }
        let bytes = response.bytes().await.map_err(|e| http_error(&e))?;
        if bytes.len() > MAX_RESPONSE_BYTES {
            return Err(AppError::new(ErrorCode::RemoteError, "Antwort zu groß"));
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| {
            AppError::new(
                ErrorCode::RemoteError,
                "keine JSON-RPC-Antwort (falscher Endpoint?)",
            )
        })?;
        parse_response(&value)
    }

    /// `apiinfo.version`, without authentication.
    pub async fn api_version(&mut self) -> AppResult<String> {
        let v = self.post("apiinfo.version", json!([]), false).await?;
        let version = v.as_str().unwrap_or_default().to_owned();
        self.version = Some(version.clone());
        Ok(version)
    }

    /// `user.login` (`username` since 5.4, `user` before); returns the session token.
    pub async fn login(&self, user: &str, password: &Secret) -> AppResult<Secret> {
        let new_api = self
            .version
            .as_deref()
            .is_some_and(|v| parse_version(v) >= (5, 4));
        let key = if new_api { "username" } else { "user" };
        let result = self
            .post(
                "user.login",
                {
                    let mut params = serde_json::Map::new();
                    params.insert(key.to_owned(), Value::String(user.to_owned()));
                    params.insert(
                        "password".to_owned(),
                        Value::String(password.expose().to_owned()),
                    );
                    Value::Object(params)
                },
                false,
            )
            .await
            .map_err(|e| {
                if e.code == ErrorCode::RemoteError {
                    AppError::new(ErrorCode::AuthFailed, e.message)
                } else {
                    e
                }
            })?;
        result
            .as_str()
            .map(Secret::new)
            .ok_or_else(|| AppError::new(ErrorCode::AuthFailed, "kein Sitzungs-Token"))
    }

    pub async fn logout(&self) {
        let _ = self.post("user.logout", json!([]), true).await;
    }

    pub async fn call(&self, method: &str, params: Value) -> AppResult<Value> {
        self.post(method, params, true).await
    }
}

// ---- mappings ----

pub fn str_of(v: &Value, key: &str) -> String {
    match v.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

pub fn opt_str(v: &Value, key: &str) -> Option<String> {
    Some(str_of(v, key)).filter(|s| !s.is_empty())
}

/// Zabbix sends numbers as strings: `"1710000000"`, `"12.5"`.
pub fn num_of(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        Some(Value::String(s)) => s.trim().parse().ok(),
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    }
    .filter(|n: &f64| n.is_finite())
}

pub fn int_of(v: &Value, key: &str) -> Option<i64> {
    num_of(v, key).map(|n| n as i64)
}

/// `public` → `pu***`; macros (`{$SNMP_COMMUNITY}`) are shown as they are, they hold no secret.
pub fn mask_community(community: &str) -> String {
    if community.starts_with("{$") {
        return community.to_owned();
    }
    let head: String = community.chars().take(2).collect();
    format!("{head}***")
}

fn availability(code: &str) -> String {
    match code {
        "1" => "available",
        "2" => "unavailable",
        _ => "unknown",
    }
    .into()
}

fn snmp_details(details: &Value) -> SnmpDetails {
    let version = match str_of(details, "version").as_str() {
        "1" => "v1",
        "3" => "v3",
        _ => "v2c",
    }
    .to_owned();
    let level = match str_of(details, "securitylevel").as_str() {
        "1" => Some("authNoPriv"),
        "2" => Some("authPriv"),
        "0" => Some("noAuthNoPriv"),
        _ => None,
    };
    let auth = match str_of(details, "authprotocol").as_str() {
        "0" => Some("MD5"),
        "1" => Some("SHA1"),
        "2" => Some("SHA224"),
        "3" => Some("SHA256"),
        "4" => Some("SHA384"),
        "5" => Some("SHA512"),
        _ => None,
    };
    let privacy = match str_of(details, "privprotocol").as_str() {
        "0" => Some("DES"),
        "1" => Some("AES128"),
        "2" => Some("AES192"),
        "3" => Some("AES256"),
        "4" => Some("AES192C"),
        "5" => Some("AES256C"),
        _ => None,
    };
    let v3 = version == "v3";
    SnmpDetails {
        community_masked: (!v3)
            .then(|| opt_str(details, "community").map(|c| mask_community(&c)))
            .flatten(),
        security_name: v3.then(|| opt_str(details, "securityname")).flatten(),
        security_level: v3.then(|| level.map(str::to_owned)).flatten(),
        auth_protocol: v3.then(|| auth.map(str::to_owned)).flatten(),
        priv_protocol: v3.then(|| privacy.map(str::to_owned)).flatten(),
        context_name: v3.then(|| opt_str(details, "contextname")).flatten(),
        version,
    }
}

pub fn parse_interface(v: &Value) -> ZabbixInterface {
    let kind = match str_of(v, "type").as_str() {
        "1" => "agent",
        "2" => "snmp",
        "3" => "ipmi",
        "4" => "jmx",
        _ => "other",
    };
    let snmp = (kind == "snmp").then(|| snmp_details(v.get("details").unwrap_or(&Value::Null)));
    ZabbixInterface {
        interface_id: str_of(v, "interfaceid"),
        kind: kind.into(),
        ip: opt_str(v, "ip"),
        dns: opt_str(v, "dns"),
        port: str_of(v, "port"),
        main: str_of(v, "main") == "1",
        available: availability(&str_of(v, "available")),
        error: opt_str(v, "error"),
        snmp,
    }
}

/// The device type from inventory, groups and templates; SNMP-only hosts are network devices.
pub fn device_type(
    inventory: Option<&str>,
    groups: &[String],
    templates: &[String],
    snmp: bool,
) -> String {
    let text = format!(
        "{} {} {}",
        inventory.unwrap_or(""),
        groups.join(" "),
        templates.join(" ")
    )
    .to_ascii_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if has(&[
        "firewall",
        "fortigate",
        "pfsense",
        "opnsense",
        "palo alto",
        "asa",
    ]) {
        "firewall"
    } else if has(&[
        "access point",
        "accesspoint",
        "wlan",
        "wireless",
        "unifi ap",
        "wifi",
    ]) {
        "accessPoint"
    } else if has(&["router", "routeros", "mikrotik", "edgerouter", "fritz"]) {
        "router"
    } else if has(&["switch", "catalyst", "procurve", "aruba", "netgear"]) {
        "switch"
    } else if has(&[
        "server",
        "linux",
        "windows",
        "vmware",
        "hypervisor",
        "database",
    ]) {
        "server"
    } else if snmp {
        "networkDevice"
    } else {
        "server"
    }
    .into()
}

/// `192.168.1.17` → `192.168.1.0/24`.
pub fn segment_of(ip: &str) -> Option<String> {
    let addr: std::net::Ipv4Addr = ip.parse().ok()?;
    let o = addr.octets();
    Some(format!("{}.{}.{}.0/24", o[0], o[1], o[2]))
}

/// `aa-bb-cc-dd-ee-ff`, `aabb.ccdd.eeff` or `AA:BB:…` → `AA:BB:CC:DD:EE:FF`; anything else is `None`.
pub fn normalize_mac(raw: &str) -> Option<String> {
    let hex: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, ':' | '-' | '.'))
        .collect();
    if hex.len() != 12 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let hex = hex.to_ascii_uppercase();
    if hex == "000000000000" || hex == "FFFFFFFFFFFF" {
        return None;
    }
    let pairs: Vec<&str> = (0..6).map(|i| &hex[i * 2..i * 2 + 2]).collect();
    Some(pairs.join(":"))
}

/// A host of `host.get` with interfaces, groups, parent templates and inventory.
pub fn parse_host(v: &Value) -> ZabbixHost {
    let names = |key: &str, field: &str| -> Vec<String> {
        v.get(key)
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|g| opt_str(g, field)).collect())
            .unwrap_or_default()
    };
    let groups = {
        let g = names("hostgroups", "name");
        if g.is_empty() {
            names("groups", "name")
        } else {
            g
        }
    };
    let templates = names("parentTemplates", "name");
    let interfaces: Vec<ZabbixInterface> = v
        .get("interfaces")
        .and_then(Value::as_array)
        .map(|a| a.iter().map(parse_interface).collect())
        .unwrap_or_default();
    let main = interfaces
        .iter()
        .find(|i| i.main && i.kind == "agent")
        .or_else(|| interfaces.iter().find(|i| i.main))
        .or(interfaces.first());
    let available = if interfaces.iter().any(|i| i.available == "available") {
        "available"
    } else if !interfaces.is_empty() && interfaces.iter().all(|i| i.available == "unavailable") {
        "unavailable"
    } else {
        "unknown"
    };
    let snmp_version = interfaces
        .iter()
        .find_map(|i| i.snmp.as_ref().map(|s| s.version.clone()));
    let inventory_type = v
        .get("inventory")
        .and_then(|i| opt_str(i, "type").or_else(|| opt_str(i, "type_full")));
    let ip = main.and_then(|i| i.ip.clone());
    let mac = v
        .get("inventory")
        .and_then(|i| opt_str(i, "macaddress_a"))
        .and_then(|m| normalize_mac(&m));
    ZabbixHost {
        mac,
        host_id: str_of(v, "hostid"),
        host: str_of(v, "host"),
        name: opt_str(v, "name").unwrap_or_else(|| str_of(v, "host")),
        monitored: str_of(v, "status") != "1",
        available: available.into(),
        segment: ip.as_deref().and_then(segment_of),
        ip,
        dns: main.and_then(|i| i.dns.clone()),
        device_type: device_type(
            inventory_type.as_deref(),
            &groups,
            &templates,
            interfaces.iter().any(|i| i.kind == "snmp")
                && !interfaces.iter().any(|i| i.kind == "agent"),
        ),
        groups,
        templates,
        snmp_version,
        interfaces,
    }
}

/// An item as `item.get` returns it, simplified for the mapping.
#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub id: String,
    /// 0 float, 3 unsigned: the `history` table to read.
    pub value_type: u8,
    pub key: String,
    pub name: String,
    pub value: Option<f64>,
    pub units: String,
    pub clock: Option<i64>,
}

pub fn parse_item(v: &Value) -> Item {
    Item {
        id: str_of(v, "itemid"),
        value_type: int_of(v, "value_type").unwrap_or(0).clamp(0, 4) as u8,
        key: str_of(v, "key_"),
        name: str_of(v, "name"),
        value: num_of(v, "lastvalue"),
        units: str_of(v, "units"),
        clock: int_of(v, "lastclock").filter(|c| *c > 0).map(|c| c * 1000),
    }
}

fn metric(
    key: &str,
    label: &str,
    unit: &str,
    value: Option<f64>,
    item: Option<&Item>,
) -> ZabbixMetric {
    ZabbixMetric {
        key: key.into(),
        label: label.into(),
        value,
        unit: unit.into(),
        item_key: item.map(|i| i.key.clone()),
        clock: item.and_then(|i| i.clock),
    }
}

/// The 12 monitoring figures from whatever items a host has. What no item gives stays `None`.
pub fn map_metrics(items: &[Item]) -> Vec<ZabbixMetric> {
    let find = |pred: &dyn Fn(&Item) -> bool| items.iter().find(|i| i.value.is_some() && pred(i));
    let k = |i: &Item, prefixes: &[&str]| prefixes.iter().any(|p| i.key.starts_with(p));
    let lname = |i: &Item| i.name.to_ascii_lowercase();

    // CPU: utilisation, or idle → 100 − idle
    let cpu_item = find(&|i| {
        (k(
            i,
            &[
                "system.cpu.util",
                "cpu.util",
                "hrProcessorLoad",
                "system.cpu.load.percent",
            ],
        ) && !i.key.contains("idle"))
            || lname(i).contains("cpu utilization")
    });
    let (cpu, cpu_src) = match cpu_item {
        Some(i) => (i.value, Some(i)),
        None => match find(&|i| i.key.starts_with("system.cpu.util") && i.key.contains("idle")) {
            Some(i) => (i.value.map(|v| (100.0 - v).max(0.0)), Some(i)),
            None => (None, None),
        },
    };
    let mem = find(&|i| {
        k(
            i,
            &["vm.memory.utilization", "vm.memory.pused", "vm.memory.util"],
        ) || i.key == "vm.memory.size[pused]"
            || lname(i).contains("memory utilization")
    });
    let disk =
        find(&|i| k(i, &["vfs.fs.size[", "vfs.fs.dependent.size["]) && i.key.ends_with(",pused]"))
            .or_else(|| find(&|i| lname(i).contains("space utilization")));
    let sum = |prefixes: &[&str]| -> (Option<f64>, Option<&Item>) {
        let list: Vec<&Item> = items
            .iter()
            .filter(|i| i.value.is_some() && k(i, prefixes))
            .collect();
        if list.is_empty() {
            (None, None)
        } else {
            (
                Some(list.iter().filter_map(|i| i.value).sum()),
                list.first().copied(),
            )
        }
    };
    let (net_in, in_src) = sum(&["net.if.in[", "net.if.in.octets"]);
    let (net_out, out_src) = sum(&["net.if.out[", "net.if.out.octets"]);
    let (errors, err_src) = sum(&["net.if.in.errors[", "net.if.out.errors["]);
    // utilisation: the busiest interface relative to its speed
    let mut util: Option<f64> = None;
    for speed in items.iter().filter(|i| i.key.starts_with("net.if.speed[")) {
        let Some(s) = speed.value.filter(|s| *s > 0.0) else {
            continue;
        };
        let suffix = &speed.key["net.if.speed".len()..];
        let rate = |dir: &str| {
            items
                .iter()
                .find(|i| i.key == format!("net.if.{dir}{suffix}"))
                .and_then(|i| i.value)
                .unwrap_or(0.0)
        };
        let u = rate("in").max(rate("out")) / s * 100.0;
        util = Some(util.map_or(u, |x: f64| x.max(u)));
    }
    let loss = find(&|i| k(i, &["icmppingloss"]));
    let latency = find(&|i| k(i, &["icmppingsec"]));
    let uptime = find(&|i| {
        k(
            i,
            &[
                "system.uptime",
                "system.net.uptime",
                "system.hw.uptime",
                "sysUpTime",
            ],
        )
    });
    let avail = find(&|i| {
        i.key == "icmpping"
            || i.key.starts_with("icmpping[")
            || k(i, &["agent.ping", "zabbix[host,agent,available]"])
    });
    let temp = items
        .iter()
        .filter(|i| {
            i.value.is_some()
                && (i.key.starts_with("sensor.temp")
                    || i.key.contains("temperature")
                    || lname(i).contains("temperature"))
        })
        .max_by(|a, b| a.value.unwrap_or(0.0).total_cmp(&b.value.unwrap_or(0.0)));
    vec![
        metric("cpu", "CPU-Auslastung", "%", cpu, cpu_src),
        metric(
            "memory",
            "RAM-Auslastung",
            "%",
            mem.and_then(|i| i.value),
            mem,
        ),
        metric("disk", "Datenträger", "%", disk.and_then(|i| i.value), disk),
        metric("netIn", "Network In", "bps", net_in, in_src),
        metric("netOut", "Network Out", "bps", net_out, out_src),
        metric("ifUtilization", "Interface-Auslastung", "%", util, None),
        metric("packetErrors", "Paketfehler", "", errors, err_src),
        metric(
            "packetLoss",
            "Paketverlust",
            "%",
            loss.and_then(|i| i.value),
            loss,
        ),
        metric(
            "latency",
            "Latenz",
            "ms",
            latency.and_then(|i| i.value).map(|s| s * 1000.0),
            latency,
        ),
        metric(
            "uptime",
            "Uptime",
            "s",
            uptime.and_then(|i| i.value),
            uptime,
        ),
        metric(
            "availability",
            "Verfügbarkeit",
            "%",
            avail
                .and_then(|i| i.value)
                .map(|v| if v > 0.0 { 100.0 } else { 0.0 }),
            avail,
        ),
        metric(
            "temperature",
            "Temperatur",
            "°C",
            temp.and_then(|i| i.value),
            temp,
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macs_are_normalized_and_junk_is_dropped() {
        assert_eq!(
            normalize_mac("aa-bb-cc-dd-ee-0f").as_deref(),
            Some("AA:BB:CC:DD:EE:0F")
        );
        assert_eq!(
            normalize_mac("aabb.ccdd.ee0f").as_deref(),
            Some("AA:BB:CC:DD:EE:0F")
        );
        assert_eq!(
            normalize_mac(" AA:BB:CC:DD:EE:0F ").as_deref(),
            Some("AA:BB:CC:DD:EE:0F")
        );
        assert_eq!(normalize_mac("00:00:00:00:00:00"), None);
        assert_eq!(normalize_mac("n/a"), None);
        assert_eq!(normalize_mac("AA:BB:CC:DD:EE"), None);
        let h = parse_host(&serde_json::json!({"hostid": "1", "host": "x",
            "inventory": {"macaddress_a": "aa:bb:cc:dd:ee:01"}}));
        assert_eq!(h.mac.as_deref(), Some("AA:BB:CC:DD:EE:01"));
        let h = parse_host(&serde_json::json!({"hostid": "1", "host": "x", "inventory": []}));
        assert_eq!(h.mac, None);
    }

    #[test]
    fn normalizes_urls_and_refuses_credentials() {
        assert_eq!(
            normalize_url(" https://zabbix.local ").unwrap(),
            (
                "https://zabbix.local".into(),
                "https://zabbix.local/api_jsonrpc.php".into()
            )
        );
        assert_eq!(
            normalize_url("https://z.example.com/zabbix/api_jsonrpc.php")
                .unwrap()
                .0,
            "https://z.example.com/zabbix"
        );
        assert_eq!(
            normalize_url("http://10.0.0.5:8080/zabbix/").unwrap().1,
            "http://10.0.0.5:8080/zabbix/api_jsonrpc.php"
        );
        for bad in [
            "ftp://x",
            "https://user:pw@z.local",
            "https://z.local/?a=1",
            "zabbix.local",
            "",
            "https://z local",
            "javascript:alert(1)",
        ] {
            assert!(normalize_url(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn chooses_the_auth_by_version() {
        assert!(uses_bearer("7.0.5"));
        assert!(uses_bearer("6.4.0"));
        assert!(!uses_bearer("6.0.30"));
        assert!(!uses_bearer("5.4"));
        assert_eq!(parse_version("x"), (0, 0));
    }

    #[test]
    fn maps_json_rpc_errors() {
        let ok = json!({"jsonrpc":"2.0","result":"7.0.5","id":1});
        assert_eq!(parse_response(&ok).unwrap(), json!("7.0.5"));
        let auth = json!({"jsonrpc":"2.0","error":{"code":-32602,"message":"Invalid params.","data":"Not authorized."},"id":1});
        assert_eq!(
            parse_response(&auth).unwrap_err().code,
            ErrorCode::AuthFailed
        );
        let perm = json!({"error":{"code":-32500,"message":"Application error.","data":"No permissions to referred object or it does not exist!"}});
        assert_eq!(
            parse_response(&perm).unwrap_err().code,
            ErrorCode::PermissionDenied
        );
        let other =
            json!({"error":{"code":-32500,"message":"Application error.","data":"Something"}});
        let e = parse_response(&other).unwrap_err();
        assert_eq!(e.code, ErrorCode::RemoteError);
        assert!(e.message.contains("-32500"));
        assert!(parse_response(&json!({})).is_err());
    }

    #[test]
    fn parses_hosts_with_snmp_v1_v2c_v3_and_masks_communities() {
        let host = json!({
            "hostid": "10084", "host": "core-sw", "name": "Core Switch", "status": "0",
            "hostgroups": [{"groupid":"7","name":"Network/Switches"}],
            "parentTemplates": [{"templateid":"1","name":"Cisco IOS by SNMP"}],
            "inventory": {"type": ""},
            "interfaces": [
                {"interfaceid":"1","type":"2","main":"1","ip":"10.0.0.2","dns":"","port":"161","available":"1",
                 "details":{"version":"2","community":"public"}},
                {"interfaceid":"2","type":"2","main":"0","ip":"10.0.0.2","dns":"","port":"161","available":"2",
                 "details":{"version":"3","securityname":"monitor","securitylevel":"2","authprotocol":"1","privprotocol":"1","authpassphrase":"geheim1","privpassphrase":"geheim2"}},
                {"interfaceid":"3","type":"2","main":"0","ip":"10.0.0.2","port":"161","available":"0",
                 "details":{"version":"1","community":"{$SNMP_COMMUNITY}"}}
            ]
        });
        let h = parse_host(&host);
        assert_eq!(h.device_type, "switch");
        assert_eq!(h.available, "available");
        assert_eq!(h.segment.as_deref(), Some("10.0.0.0/24"));
        assert_eq!(h.snmp_version.as_deref(), Some("v2c"));
        let v2 = h.interfaces[0].snmp.as_ref().unwrap();
        assert_eq!(v2.community_masked.as_deref(), Some("pu***"));
        let v3 = h.interfaces[1].snmp.as_ref().unwrap();
        assert_eq!(
            (
                v3.version.as_str(),
                v3.security_level.as_deref(),
                v3.auth_protocol.as_deref(),
                v3.priv_protocol.as_deref()
            ),
            ("v3", Some("authPriv"), Some("SHA1"), Some("AES128"))
        );
        assert!(v3.community_masked.is_none());
        let serialized = serde_json::to_string(&h).unwrap();
        assert!(
            !serialized.contains("geheim") && !serialized.contains("public"),
            "no secret leaves"
        );
        assert_eq!(
            h.interfaces[2]
                .snmp
                .as_ref()
                .unwrap()
                .community_masked
                .as_deref(),
            Some("{$SNMP_COMMUNITY}")
        );
    }

    #[test]
    fn classifies_devices() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(device_type(None, &s(&["Firewalls"]), &[], true), "firewall");
        assert_eq!(device_type(Some("Router"), &[], &[], true), "router");
        assert_eq!(
            device_type(None, &[], &s(&["Linux by Zabbix agent"]), false),
            "server"
        );
        assert_eq!(
            device_type(None, &s(&["Hallway"]), &s(&["Generic by SNMP"]), true),
            "networkDevice"
        );
        assert_eq!(
            device_type(None, &s(&["Office WLAN"]), &[], true),
            "accessPoint"
        );
    }

    fn item(key: &str, value: f64) -> Item {
        Item {
            id: key.into(),
            value_type: 0,
            key: key.into(),
            name: key.into(),
            value: Some(value),
            units: String::new(),
            clock: Some(1000),
        }
    }

    #[test]
    fn maps_linux_agent_items() {
        let items = vec![
            item("system.cpu.util", 12.5),
            item("vm.memory.utilization", 40.0),
            item("vfs.fs.dependent.size[/,pused]", 71.0),
            item("net.if.in[\"eth0\"]", 1_000_000.0),
            item("net.if.out[\"eth0\"]", 250_000.0),
            item("net.if.speed[\"eth0\"]", 10_000_000.0),
            item("system.uptime", 86400.0),
            item("agent.ping", 1.0),
        ];
        let m = map_metrics(&items);
        let get = |k: &str| m.iter().find(|x| x.key == k).unwrap().value;
        assert_eq!(get("cpu"), Some(12.5));
        assert_eq!(get("memory"), Some(40.0));
        assert_eq!(get("disk"), Some(71.0));
        assert_eq!(get("netIn"), Some(1_000_000.0));
        assert_eq!(get("ifUtilization"), Some(10.0));
        assert_eq!(get("availability"), Some(100.0));
        assert_eq!(get("temperature"), None, "no sensor, no value");
        assert_eq!(get("latency"), None);
        assert_eq!(m.len(), 12);
    }

    #[test]
    fn maps_generic_snmp_items_with_idle_cpu_and_icmp() {
        let items = vec![
            item("system.cpu.util[,idle]", 70.0),
            item("net.if.in[ifHCInOctets.1]", 10.0),
            item("net.if.in[ifHCInOctets.2]", 30.0),
            item("net.if.in.errors[ifInErrors.1]", 2.0),
            item("net.if.out.errors[ifOutErrors.1]", 1.0),
            item("icmppingsec", 0.0042),
            item("icmppingloss", 0.5),
            item("icmpping", 1.0),
            item("sensor.temp.value[ciscoEnvMonTemperatureValue.1]", 41.0),
            item("sensor.temp.value[ciscoEnvMonTemperatureValue.2]", 44.0),
        ];
        let m = map_metrics(&items);
        let get = |k: &str| m.iter().find(|x| x.key == k).unwrap().value;
        assert_eq!(get("cpu"), Some(30.0));
        assert_eq!(get("netIn"), Some(40.0));
        assert_eq!(get("packetErrors"), Some(3.0));
        assert!((get("latency").unwrap() - 4.2).abs() < 1e-9);
        assert_eq!(get("packetLoss"), Some(0.5));
        assert_eq!(get("temperature"), Some(44.0));
        assert_eq!(get("memory"), None);
    }
}
