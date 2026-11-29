//! DTOs shared with the frontend. `src/app/core/models/` mirrors them (camelCase on the wire).

use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Facts about the app and the machine.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub app_version: String,
    pub os: String,
    pub arch: String,
    pub data_dir: String,
    pub settings_path: String,
    /// The LAN scan works on this system (macOS for now).
    pub scan_supported: bool,
    /// The language of the system (`en-US`, `de-DE`); `None` when it cannot be read.
    pub locale: Option<String>,
}

/// A network interface with an IPv4 address that can be scanned.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanInterface {
    /// `en0`
    pub name: String,
    /// What the system calls it: `Wi-Fi`, `Thunderbolt Bridge`.
    pub hardware_port: Option<String>,
    pub mac: Option<String>,
    pub address: String,
    pub prefix: u8,
    /// `255.255.255.0`
    pub netmask: String,
    pub gateway: Option<String>,
    /// The interface of the default route.
    pub is_default: bool,
    /// The range a scan without a chosen one covers.
    pub first: String,
    pub last: String,
}

/// What a scan covers; every field may be left out.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LanScanOptions {
    /// `None`: the interface of the default route.
    pub interface: Option<String>,
    /// `None`: the subnet of the interface (at most the /24 around this computer).
    pub range: Option<LanRange>,
    /// Check the common TCP ports of every device.
    pub ports: bool,
    /// More ports to check with the common ones (ports found by port scans before).
    pub extra_ports: Vec<u16>,
    /// Keep the devices of the last scan of the same network (live scan) and update them.
    pub keep: bool,
}

/// A range of addresses the user chose to scan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanRange {
    pub first: String,
    pub last: String,
}

/// The network a scan covers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanNetwork {
    pub interface: String,
    /// This computer's address on it.
    pub address: String,
    pub prefix: u8,
    /// First and last address probed.
    pub first: String,
    pub last: String,
    pub gateway: Option<String>,
    /// This computer's MAC address on the interface.
    pub mac: Option<String>,
}

/// One device of the local network. Every field but `ipv4`/`mac` fills in while the scan runs.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanDevice {
    pub ipv4: Option<String>,
    /// Link-local IPv6 addresses (`fe80::/10`).
    pub ipv6_local: Vec<String>,
    /// Every other unicast IPv6 address (global and unique local).
    pub ipv6_global: Vec<String>,
    /// `AA:BB:CC:00:11:22`
    pub mac: Option<String>,
    pub vendor: Option<String>,
    /// A locally administered (private, random) MAC address: it has no vendor.
    pub random_mac: bool,
    /// The best name: DNS, else mDNS, else NetBIOS.
    pub hostname: Option<String>,
    /// Reverse DNS (PTR) of the network's resolver, usually the router.
    pub dns_name: Option<String>,
    /// Reverse lookup the device answered itself over mDNS (Bonjour).
    pub mdns_name: Option<String>,
    /// NetBIOS name (Windows, Samba) and its workgroup or domain.
    pub netbios_name: Option<String>,
    pub netbios_group: Option<String>,
    /// Open TCP ports of the common list; `None`: not checked (yet).
    pub open_ports: Option<Vec<u16>>,
    /// Round trip of the first ICMP echo reply; `None`: it did not answer ping.
    pub ping_ms: Option<f64>,
    /// This computer.
    pub is_self: bool,
    /// The gateway of the default route.
    pub is_gateway: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LanPhase {
    Idle,
    /// Probing every address (ICMP, ARP).
    Discovering,
    /// Asking the devices found for their names.
    Resolving,
    Done,
    Stopped,
    Failed,
}

/// Everything the frontend shows of the scan; sent whole as `lan://state`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanScanState {
    /// Counts up with every scan, so late updates of an earlier one can be told apart.
    pub scan_id: u64,
    pub phase: LanPhase,
    /// 0 … 1
    pub progress: f64,
    pub network: Option<LanNetwork>,
    /// Sorted: by IPv4 address, devices with IPv6 only at the end.
    pub devices: Vec<LanDevice>,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// What limited the result (no ping without rights, hidden ARP table …).
    pub hints: Vec<String>,
    pub error: Option<String>,
}

impl Default for LanScanState {
    fn default() -> Self {
        Self {
            scan_id: 0,
            phase: LanPhase::Idle,
            progress: 0.0,
            network: None,
            devices: Vec::new(),
            started_at: None,
            finished_at: None,
            hints: Vec::new(),
            error: None,
        }
    }
}

/// Which ports a port scan of one device covers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PortScanSpec {
    /// The `top` ports Nmap finds open most often, and the `extra` ports (found before).
    Common {
        top: u16,
        #[serde(default)]
        extra: Vec<u16>,
    },
    /// 1 … 65535.
    All,
    /// `80, 443, 1000-1100`
    List { list: String },
}

/// The port scan of one device; sent whole as `lan://ports`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortScanState {
    /// Counts up with every port scan.
    pub scan_id: u64,
    pub ip: Option<String>,
    /// What was scanned, in words (`die 1000 häufigsten Ports`).
    pub label: String,
    pub total: u32,
    pub done: u32,
    /// Open ports found so far, sorted.
    pub open: Vec<u16>,
    pub running: bool,
    /// Ended by the user before all ports were tried.
    pub stopped: bool,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
}
