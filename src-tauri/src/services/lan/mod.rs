//! The LAN scan: every device of the local network in a few seconds, without root and without
//! external tools.
//!
//! 1. **Discovery** (≈ 2.6 s): an ICMP echo request to every address of the range (three rounds
//!    for the silent ones). Sending makes the system resolve each address by ARP, so its ARP table
//!    – read every 400 ms – also shows devices whose firewall drops ping.
//! 2. **Names**, as soon as a device turns up: reverse DNS at the network's resolver (usually the
//!    router, which knows its DHCP clients), reverse mDNS at the device itself (Bonjour) and a
//!    NetBIOS node status (Windows, NAS). The vendor comes from the IEEE registries.
//! 3. **IPv6**: an echo request to all nodes (`ff02::1`) from the link-local and every global
//!    address; the NDP table then maps the answers to MAC addresses and so to the devices.
//!
//! The state goes to the frontend whole, at most every 120 ms, as `lan://state`.

pub mod dns;
pub mod icmp;
pub mod netbios;
pub mod network;
pub mod nmap_ports;
pub mod ports;
pub mod portscan;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::atomic::{AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tokio::net::UdpSocket;
use tokio::sync::Semaphore;
use tokio::task::{JoinHandle, JoinSet};

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::{
    now_ms, LanDevice, LanInterface, LanNetwork, LanPhase, LanScanOptions, LanScanState,
    PortScanSpec, PortScanState,
};
use crate::services::neighbors::{self, is_random_mac};
use crate::services::Notifier;
use network::NetInterface;

pub const EVENT_STATE: &str = "lan://state";

/// How long every address is probed.
const DISCOVERY: Duration = Duration::from_millis(2600);
/// Echo request rounds (from the start of the scan); later rounds only go to the silent ones.
const ROUNDS_MS: [u64; 3] = [0, 800, 1600];
const ARP_POLL: Duration = Duration::from_millis(400);
const LOOKUP_TIMEOUT: Duration = Duration::from_millis(1500);
/// Devices asked for their names at the same time.
const LOOKUP_CONCURRENCY: usize = 48;
const IPV6_LISTEN: Duration = Duration::from_millis(1500);
const EMIT_EVERY: Duration = Duration::from_millis(120);
/// Share of the progress bar for the discovery; the names take the rest.
const DISCOVERY_SHARE: f64 = 0.6;

static NEXT_QUERY_ID: AtomicU16 = AtomicU16::new(0);

/// A transaction id for DNS and NetBIOS; starts at a value of the clock.
fn query_id() -> u16 {
    if NEXT_QUERY_ID.load(Ordering::Relaxed) == 0 {
        NEXT_QUERY_ID.store((now_ms() as u16) | 1, Ordering::Relaxed);
    }
    NEXT_QUERY_ID.fetch_add(1, Ordering::Relaxed)
}

/// The interface to scan: the one asked for, else the one of the default route, else the first.
pub fn pick_interface<'a>(
    interfaces: &'a [NetInterface],
    requested: Option<&str>,
    default: Option<&str>,
) -> AppResult<&'a NetInterface> {
    if let Some(name) = requested {
        return interfaces.iter().find(|i| i.name == name).ok_or_else(|| {
            AppError::invalid(crate::tr!(
                de: "Die Schnittstelle {name} hat keine IPv4-Adresse.",
                en: "The interface {name} has no IPv4 address.",
                fr: "L’interface {name} n’a pas d’adresse IPv4.",
                es: "La interfaz {name} no tiene dirección IPv4.",
                pl: "Interfejs {name} nie ma adresu IPv4.",
                ru: "У интерфейса {name} нет IPv4-адреса.",
            ))
        });
    }
    default
        .and_then(|d| interfaces.iter().find(|i| i.name == d))
        .or_else(|| interfaces.first())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::NetworkError,
                crate::tr!(
                    de: "Keine Netzwerkschnittstelle mit IPv4-Adresse gefunden – ist der Rechner mit einem Netzwerk verbunden?",
                    en: "No network interface with an IPv4 address – is this computer connected to a network?",
                    fr: "Aucune interface réseau avec une adresse IPv4 trouvée – cet ordinateur est-il connecté à un réseau ?",
                    es: "No se encontró ninguna interfaz de red con dirección IPv4; ¿está este equipo conectado a una red?",
                    pl: "Nie znaleziono interfejsu sieciowego z adresem IPv4 – czy komputer jest połączony z siecią?",
                    ru: "Сетевой интерфейс с IPv4-адресом не найден — подключён ли компьютер к сети?",
                ),
            )
        })
}

/// `name` is the best name of a device: DNS, else mDNS, else NetBIOS.
fn best_name(device: &LanDevice) -> Option<String> {
    device
        .dns_name
        .clone()
        .or_else(|| device.mdns_name.clone())
        .or_else(|| device.netbios_name.clone())
}

/// Adds `ip` to `list` once, sorted.
fn add_ip(list: &mut Vec<String>, ip: Ipv6Addr) {
    let text = ip.to_string();
    if !list.contains(&text) {
        list.push(text);
        list.sort();
    }
}

fn add_ipv6(device: &mut LanDevice, ip: Ipv6Addr) {
    if network::is_link_local_v6(&ip) {
        add_ip(&mut device.ipv6_local, ip);
    } else {
        add_ip(&mut device.ipv6_global, ip);
    }
}

/// What a scan needs to know before it starts.
#[derive(Debug, Clone)]
struct Plan {
    id: u64,
    interface: NetInterface,
    first: Ipv4Addr,
    last: Ipv4Addr,
    resolver: Option<IpAddr>,
    mac: Option<String>,
    /// The TCP ports to check on every device; `None`: no check.
    ports: Option<Arc<[u16]>>,
}

/// The state of the current scan, and what is not shown of it.
#[derive(Default)]
struct Scan {
    state: LanScanState,
    v4: BTreeMap<Ipv4Addr, LanDevice>,
    /// Devices seen with IPv6 only, by MAC address.
    v6_only: BTreeMap<String, LanDevice>,
    gateway: Option<Ipv4Addr>,
    started: Option<Instant>,
    lookups_total: usize,
    lookups_done: usize,
    /// Devices found in this round (a live scan starts with those of the round before).
    seen: HashSet<Ipv4Addr>,
    /// Devices that answered ping in this round.
    pinged: HashSet<Ipv4Addr>,
    dirty: bool,
}

impl Scan {
    fn snapshot(&self) -> LanScanState {
        let mut state = self.state.clone();
        state.devices = self
            .v4
            .values()
            .chain(self.v6_only.values())
            .cloned()
            .collect();
        state.progress = match state.phase {
            LanPhase::Discovering => {
                let elapsed = self.started.map_or(0.0, |s| s.elapsed().as_secs_f64());
                DISCOVERY_SHARE * (elapsed / DISCOVERY.as_secs_f64()).min(1.0)
            }
            LanPhase::Resolving => {
                let done = if self.lookups_total == 0 {
                    1.0
                } else {
                    self.lookups_done as f64 / self.lookups_total as f64
                };
                DISCOVERY_SHARE + (1.0 - DISCOVERY_SHARE) * done
            }
            LanPhase::Idle => 0.0,
            _ => 1.0,
        };
        state
    }

    /// The device of `ip`, added when new; `true` when it is new.
    fn device(&mut self, ip: Ipv4Addr) -> (&mut LanDevice, bool) {
        let gateway = self.gateway;
        let mut added = false;
        let device = self.v4.entry(ip).or_insert_with(|| {
            added = true;
            LanDevice {
                ipv4: Some(ip.to_string()),
                is_gateway: Some(ip) == gateway,
                ..LanDevice::default()
            }
        });
        (device, added)
    }

    fn set_mac(device: &mut LanDevice, mac: &str) {
        if device.mac.as_deref() == Some(mac) {
            return;
        }
        device.mac = Some(mac.to_owned());
        device.random_mac = is_random_mac(mac);
        device.vendor = neighbors::vendor(mac);
    }
}

struct Inner {
    notifier: Arc<dyn Notifier>,
    scan: Mutex<Scan>,
    task: Mutex<Option<JoinHandle<()>>>,
    next_id: AtomicU64,
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, Scan> {
        self.scan.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Changes the scan `id`; nothing happens once another scan started.
    fn with<R>(&self, id: u64, f: impl FnOnce(&mut Scan) -> R) -> Option<R> {
        let mut scan = self.lock();
        if scan.state.scan_id != id {
            return None;
        }
        scan.dirty = true;
        Some(f(&mut scan))
    }

    fn emit(&self) {
        let snapshot = {
            let mut scan = self.lock();
            scan.dirty = false;
            scan.snapshot()
        };
        match serde_json::to_value(&snapshot) {
            Ok(value) => self.notifier.emit(EVENT_STATE, value),
            Err(e) => log::warn!("scan state not sent: {e}"),
        }
    }

    /// Sends the state when it changed (while probing always: the progress moves).
    fn emit_if_changed(&self) {
        let due = {
            let scan = self.lock();
            scan.dirty || scan.state.phase == LanPhase::Discovering
        };
        if due {
            self.emit();
        }
    }

    fn abort_task(&self) {
        if let Some(task) = self.task.lock().unwrap_or_else(|e| e.into_inner()).take() {
            task.abort();
        }
    }
}

/// Runs one scan at a time; a new one ends the one before.
#[derive(Clone)]
pub struct LanService {
    inner: Arc<Inner>,
    ports: portscan::PortScanner,
}

impl LanService {
    pub fn new(notifier: Arc<dyn Notifier>) -> Self {
        Self {
            ports: portscan::PortScanner::new(notifier.clone()),
            inner: Arc::new(Inner {
                notifier,
                scan: Mutex::new(Scan::default()),
                task: Mutex::new(None),
                next_id: AtomicU64::new(1),
            }),
        }
    }

    /// `true` where the scan works (macOS for now: ARP and NDP tables are read with its tools).
    pub fn supported() -> bool {
        cfg!(target_os = "macos")
    }

    /// The interfaces that can be scanned with what the system says about them.
    pub async fn interfaces(&self) -> Vec<LanInterface> {
        let ((_, default), ethers, ports) = tokio::join!(
            network::default_route(),
            network::ethers(),
            network::hardware_ports()
        );
        let mut out = Vec::new();
        for i in network::interfaces() {
            let gateway = network::gateway_of(&i.name)
                .await
                .filter(|g| network::subnet(*g, i.prefix) == network::subnet(i.ipv4, i.prefix));
            let (first, last) = network::scan_range(i.ipv4, i.prefix);
            out.push(LanInterface {
                is_default: default.as_deref() == Some(i.name.as_str()),
                hardware_port: ports.get(&i.name).cloned(),
                mac: ethers.get(&i.name).cloned(),
                address: i.ipv4.to_string(),
                prefix: i.prefix,
                netmask: network::netmask(i.prefix).to_string(),
                gateway: gateway.map(|g| g.to_string()),
                first: first.to_string(),
                last: last.to_string(),
                name: i.name,
            });
        }
        out
    }

    pub fn state(&self) -> LanScanState {
        self.inner.lock().snapshot()
    }

    /// Starts a scan of `interface` (default: the one of the default route) over `range` (default:
    /// the subnet, at most the /24 around this computer), with a check of common TCP ports when
    /// `ports` is set, and returns its first state. A running scan ends first.
    pub async fn start(&self, options: LanScanOptions) -> AppResult<LanScanState> {
        let LanScanOptions {
            interface,
            range,
            ports,
            extra_ports,
            keep,
        } = options;
        if !Self::supported() {
            return Err(AppError::new(
                ErrorCode::Unsupported,
                crate::tr!(
                    de: "der LAN-Scan läuft vorerst nur unter macOS",
                    en: "the LAN scan works only on macOS for now",
                    fr: "l’analyse LAN ne fonctionne pour l’instant que sous macOS",
                    es: "el escaneo LAN solo funciona en macOS por ahora",
                    pl: "skanowanie LAN działa na razie tylko w systemie macOS",
                    ru: "сканирование LAN пока работает только в macOS",
                ),
            ));
        }
        let interfaces = network::interfaces();
        let (_, default) = network::default_route().await;
        let chosen = pick_interface(&interfaces, interface.as_deref(), default.as_deref())?.clone();
        let (first, last) = match range {
            Some(range) => {
                let parse = |v: &str| {
                    v.trim().parse::<Ipv4Addr>().map_err(|_| {
                        AppError::invalid(crate::tr!(
                            de: "„{v}“ ist keine IPv4-Adresse",
                            en: "“{v}” is no IPv4 address",
                            fr: "« {v} » n’est pas une adresse IPv4",
                            es: "«{v}» no es una dirección IPv4",
                            pl: "„{v}” nie jest adresem IPv4",
                            ru: "«{v}» не является IPv4-адресом",
                        ))
                    })
                };
                network::check_range(
                    parse(&range.first)?,
                    parse(&range.last)?,
                    chosen.ipv4,
                    chosen.prefix,
                )?
            }
            None => network::scan_range(chosen.ipv4, chosen.prefix),
        };
        self.inner.abort_task();
        let own_subnet = network::subnet(chosen.ipv4, chosen.prefix);
        let gateway = network::gateway_of(&chosen.name)
            .await
            .filter(|g| network::subnet(*g, chosen.prefix) == own_subnet);
        let mac = network::ethers().await.remove(&chosen.name);
        let resolver = network::resolver(gateway).await;
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        let plan = Plan {
            id,
            interface: chosen.clone(),
            first,
            last,
            resolver,
            mac: mac.clone(),
            ports: ports.then(|| ports::check_list(&extra_ports).into()),
        };
        {
            let mut scan = self.inner.lock();
            // a live scan keeps the devices of the same network; the new round updates them
            let same = scan.state.network.as_ref().is_some_and(|n| {
                n.interface == chosen.name
                    && n.first == first.to_string()
                    && n.last == last.to_string()
            });
            let (v4, v6_only) = if keep && same {
                (
                    std::mem::take(&mut scan.v4),
                    std::mem::take(&mut scan.v6_only),
                )
            } else {
                Default::default()
            };
            *scan = Scan {
                v4,
                v6_only,
                state: LanScanState {
                    scan_id: id,
                    phase: LanPhase::Discovering,
                    network: Some(LanNetwork {
                        interface: chosen.name.clone(),
                        address: chosen.ipv4.to_string(),
                        prefix: chosen.prefix,
                        first: first.to_string(),
                        last: last.to_string(),
                        gateway: gateway.map(|g| g.to_string()),
                        mac: mac.clone(),
                    }),
                    started_at: Some(now_ms()),
                    ..LanScanState::default()
                },
                gateway,
                started: Some(Instant::now()),
                dirty: true,
                ..Scan::default()
            };
            let (me, _) = scan.device(chosen.ipv4);
            me.is_self = true;
            if let Some(mac) = &mac {
                Scan::set_mac(me, mac);
            }
            for ip in &chosen.ipv6 {
                add_ipv6(me, *ip);
            }
        }
        log::info!(
            "LAN scan {id}: {} {first} – {last}, resolver {resolver:?}",
            chosen.name
        );
        let inner = self.inner.clone();
        let task = tokio::spawn(run(inner, plan));
        *self.inner.task.lock().unwrap_or_else(|e| e.into_inner()) = Some(task);
        self.inner.emit();
        Ok(self.state())
    }

    /// Ends the running scan; what it found stays.
    pub fn stop(&self) -> LanScanState {
        self.inner.abort_task();
        {
            let mut scan = self.inner.lock();
            if matches!(
                scan.state.phase,
                LanPhase::Discovering | LanPhase::Resolving
            ) {
                scan.state.phase = LanPhase::Stopped;
                scan.state.finished_at = Some(now_ms());
            }
        }
        self.inner.emit();
        self.state()
    }

    /// Forgets the result (and ends a running scan).
    pub fn clear(&self) -> LanScanState {
        self.inner.abort_task();
        {
            let mut scan = self.inner.lock();
            let id = scan.state.scan_id;
            *scan = Scan::default();
            scan.state.scan_id = id;
        }
        self.inner.emit();
        self.state()
    }

    /// Ends everything when the app quits.
    pub fn shutdown(&self) {
        self.inner.abort_task();
        self.ports.shutdown();
    }

    /// Scans the ports of `spec` on a device of the list (no other address: the port scan is for
    /// the devices of the own network). The open ports found go into the device as well.
    pub async fn port_scan_start(&self, ip: &str, spec: &PortScanSpec) -> AppResult<PortScanState> {
        let ip: Ipv4Addr = ip.trim().parse().map_err(|_| {
            AppError::invalid(crate::tr!(
                de: "„{ip}“ ist keine IPv4-Adresse",
                en: "“{ip}” is no IPv4 address",
                fr: "« {ip} » n’est pas une adresse IPv4",
                es: "«{ip}» no es una dirección IPv4",
                pl: "„{ip}” nie jest adresem IPv4",
                ru: "«{ip}» не является IPv4-адресом",
            ))
        })?;
        if !self.inner.lock().v4.contains_key(&ip) {
            return Err(AppError::invalid(crate::tr!(
                de: "{ip} ist kein Gerät der Liste – erst das Netz scannen",
                en: "{ip} is no device of the list – scan the network first",
                fr: "{ip} ne figure pas dans la liste – lancez d’abord une analyse du réseau",
                es: "{ip} no es un dispositivo de la lista; escanea primero la red",
                pl: "{ip} nie znajduje się na liście – najpierw przeskanuj sieć",
                ru: "{ip} отсутствует в списке — сначала просканируйте сеть",
            )));
        }
        let (ports, label) = portscan::ports_of(spec)?;
        let inner = self.inner.clone();
        Ok(self
            .ports
            .start(ip, ports, label, move |found| {
                {
                    let mut scan = inner.lock();
                    let Some(device) = scan.v4.get_mut(&ip) else {
                        return;
                    };
                    let mut all = device.open_ports.clone().unwrap_or_default();
                    all.extend(found);
                    all.sort_unstable();
                    all.dedup();
                    device.open_ports = Some(all);
                    scan.dirty = true;
                }
                inner.emit();
            })
            .await)
    }

    pub fn port_scan_stop(&self) -> PortScanState {
        self.ports.stop()
    }

    pub fn port_scan_state(&self) -> PortScanState {
        self.ports.state()
    }
}

/// One scan from probing to names. Aborting it drops every task it started.
async fn run(inner: Arc<Inner>, plan: Plan) {
    let id = plan.id;
    let mut background = JoinSet::new();
    {
        let inner = inner.clone();
        background.spawn(async move {
            let mut tick = tokio::time::interval(EMIT_EVERY);
            loop {
                tick.tick().await;
                inner.emit_if_changed();
            }
        });
    }
    let semaphore = Arc::new(Semaphore::new(LOOKUP_CONCURRENCY));
    let connects = plan
        .ports
        .clone()
        .map(|list| (Arc::new(Semaphore::new(ports::CONCURRENCY)), list));
    let mut lookups: JoinSet<()> = JoinSet::new();
    let mut asked: HashSet<Ipv4Addr> = HashSet::new();
    let mut ask = |ip: Ipv4Addr, lookups: &mut JoinSet<()>| {
        if asked.insert(ip) {
            inner.with(id, |scan| scan.lookups_total += 1);
            lookups.spawn(lookup(
                inner.clone(),
                id,
                ip,
                plan.resolver,
                semaphore.clone(),
                connects.clone(),
            ));
        }
    };
    ask(plan.interface.ipv4, &mut lookups);

    let hints = discover(&inner, &plan, |ip| ask(ip, &mut lookups)).await;
    inner.with(id, |scan| {
        // what did not answer in this round shows so (a live scan kept the old value until now)
        let pinged = std::mem::take(&mut scan.pinged);
        for (ip, device) in scan.v4.iter_mut() {
            if !pinged.contains(ip) {
                device.ping_ms = None;
            }
        }
        scan.pinged = pinged;
        scan.state.hints = hints;
        scan.state.phase = LanPhase::Resolving;
    });
    lookups.spawn(discover_v6(inner.clone(), plan.clone()));
    while lookups.join_next().await.is_some() {}
    inner.with(id, |scan| {
        scan.state.phase = LanPhase::Done;
        scan.state.finished_at = Some(now_ms());
    });
    background.abort_all();
    inner.emit();
    let count = inner.lock().v4.len();
    log::info!("LAN scan {id}: {count} devices");
}

/// Probes every address of the range and reads the ARP table while doing so. Calls `found` for
/// every new device; returns hints about what limited the result.
async fn discover(inner: &Arc<Inner>, plan: &Plan, mut found: impl FnMut(Ipv4Addr)) -> Vec<String> {
    let id = plan.id;
    let targets = network::addresses(plan.first, plan.last);
    let mut hints = Vec::new();
    let icmp = match icmp::open_v4() {
        Ok(socket) => Some(Arc::new(socket)),
        Err(e) => {
            log::warn!("no ICMP socket: {e}");
            hints.push(crate::tr!(
                de: "Ping ist nicht möglich ({e}); Geräte werden nur über die ARP-Tabelle gefunden.",
                en: "Ping is not possible ({e}); devices are found through the ARP table only.",
                fr: "Le ping est impossible ({e}) ; les appareils sont détectés uniquement via la table ARP.",
                es: "No es posible hacer ping ({e}); los dispositivos se detectan solo mediante la tabla ARP.",
                pl: "Ping jest niemożliwy ({e}); urządzenia są wykrywane wyłącznie na podstawie tablicy ARP.",
                ru: "Пинг невозможен ({e}); устройства обнаруживаются только по таблице ARP.",
            ));
            None
        }
    };
    let known: Arc<Mutex<HashSet<Ipv4Addr>>> = Arc::default();
    let sent: Arc<Mutex<HashMap<Ipv4Addr, Instant>>> = Arc::default();
    let mut sender = JoinSet::new();
    sender.spawn(send_rounds(
        icmp.clone(),
        targets.clone(),
        known.clone(),
        sent.clone(),
    ));

    let deadline = tokio::time::Instant::now() + DISCOVERY;
    let mut arp_tick = tokio::time::interval(ARP_POLL);
    let mut answered = 0usize;
    let mut hidden = false;
    let mut add = |ip: Ipv4Addr, mac: Option<&str>, rtt: Option<Duration>| {
        // the ARP table also holds what was seen before: only what is in the range counts
        if !network::in_range(ip, plan.first, plan.last) && ip != plan.interface.ipv4 {
            return;
        }
        known.lock().unwrap_or_else(|e| e.into_inner()).insert(ip);
        let first_sight = inner
            .with(id, |scan| {
                let first_sight = scan.seen.insert(ip);
                let first_answer = rtt.is_some() && scan.pinged.insert(ip);
                let (device, _) = scan.device(ip);
                if let Some(mac) = mac {
                    Scan::set_mac(device, mac);
                }
                if let (Some(rtt), true) = (rtt, first_answer) {
                    device.ping_ms = Some((rtt.as_secs_f64() * 10_000.0).round() / 10.0);
                }
                first_sight
            })
            .unwrap_or(false);
        if first_sight || rtt.is_some() {
            found(ip);
        }
    };
    loop {
        let recv = async {
            let mut buf = [0u8; 1500];
            match &icmp {
                Some(socket) => socket
                    .recv_from(&mut buf)
                    .await
                    .map(|(len, from)| (buf[..len].to_vec(), from)),
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = tokio::time::sleep_until(deadline) => break,
            _ = arp_tick.tick() => {
                let table = neighbors::read_arp().await;
                hidden = table.hidden;
                for n in table.neighbors {
                    add(n.ip, Some(&n.mac), None);
                }
            }
            received = recv => {
                let Ok((packet, SocketAddr::V4(from))) = received else { continue };
                if icmp::parse_echo_reply(&packet, false).is_none() {
                    continue;
                }
                let ip = *from.ip();
                let rtt = sent
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&ip)
                    .map(Instant::elapsed);
                answered += 1;
                add(ip, None, Some(rtt.unwrap_or_default()));
            }
        }
    }
    sender.abort_all();
    // what answered last
    let table = neighbors::read_arp().await;
    hidden = hidden && table.hidden;
    for n in table.neighbors {
        add(n.ip, Some(&n.mac), None);
    }
    if hidden && cfg!(target_os = "macos") {
        hints.push(crate::tr!(
            de: "macOS gibt die ARP-Tabelle nicht frei: MAC-Adressen und Hersteller fehlen, Geräte ohne \
                 Ping-Antwort werden nicht gefunden. Abhilfe: Systemeinstellungen → Datenschutz & \
                 Sicherheit → Lokales Netzwerk → Network Commander erlauben.",
            en: "macOS does not hand out the ARP table: MAC addresses and vendors are missing, devices \
                 that do not answer ping are not found. Fix: System Settings → Privacy & Security → \
                 Local Network → allow Network Commander.",
            fr: "macOS ne communique pas la table ARP : les adresses MAC et les fabricants manquent, \
                 et les appareils qui ne répondent pas au ping ne sont pas détectés. Solution : \
                 Réglages Système → Confidentialité et sécurité → Réseau local → autoriser Network Commander.",
            es: "macOS no entrega la tabla ARP: faltan las direcciones MAC y los fabricantes, y no se \
                 detectan los dispositivos que no responden al ping. Solución: Ajustes del Sistema → \
                 Privacidad y seguridad → Red local → permitir Network Commander.",
            pl: "macOS nie udostępnia tablicy ARP: brakuje adresów MAC i producentów, a urządzenia \
                 nieodpowiadające na ping nie są wykrywane. Rozwiązanie: Ustawienia systemowe → \
                 Prywatność i ochrona → Sieć lokalna → zezwól Network Commander.",
            ru: "macOS не предоставляет таблицу ARP: отсутствуют MAC-адреса и производители, а \
                 устройства, не отвечающие на пинг, не обнаруживаются. Решение: Системные настройки → \
                 Конфиденциальность и безопасность → Локальная сеть → разрешить Network Commander.",
        ));
    }
    log::info!("LAN scan {id}: {answered} ping answers");
    hints
}

/// Sends the echo requests: round one to every address, the later rounds to the silent ones. A
/// UDP datagram to the discard port goes along, so the address is resolved by ARP even without an
/// ICMP socket.
async fn send_rounds(
    icmp: Option<Arc<UdpSocket>>,
    targets: Vec<Ipv4Addr>,
    known: Arc<Mutex<HashSet<Ipv4Addr>>>,
    sent: Arc<Mutex<HashMap<Ipv4Addr, Instant>>>,
) {
    let udp = UdpSocket::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)))
        .await
        .ok();
    let ident = (std::process::id() as u16) ^ 0x4e43;
    let start = tokio::time::Instant::now();
    for (round, at) in ROUNDS_MS.iter().enumerate() {
        tokio::time::sleep_until(start + Duration::from_millis(*at)).await;
        let silent: Vec<(usize, Ipv4Addr)> = {
            let known = known.lock().unwrap_or_else(|e| e.into_inner());
            targets
                .iter()
                .copied()
                .enumerate()
                .filter(|(_, ip)| round == 0 || !known.contains(ip))
                .collect()
        };
        for (n, (seq, ip)) in silent.into_iter().enumerate() {
            let to = SocketAddr::from((ip, 0));
            if let Some(socket) = &icmp {
                sent.lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(ip, Instant::now());
                let _ = socket
                    .send_to(&icmp::echo_request_v4(ident, seq as u16), to)
                    .await;
            }
            if let Some(udp) = &udp {
                let _ = udp.send_to(&[0], SocketAddr::from((ip, 9))).await;
            }
            // a short breath every 32 addresses keeps the ARP queue of the system from overflowing
            if n % 32 == 31 {
                tokio::time::sleep(Duration::from_millis(3)).await;
            }
        }
    }
}

/// Asks `ip` for its names: reverse DNS, reverse mDNS, NetBIOS. Each answer shows as it comes.
async fn lookup(
    inner: Arc<Inner>,
    id: u64,
    ip: Ipv4Addr,
    resolver: Option<IpAddr>,
    semaphore: Arc<Semaphore>,
    connects: Option<(Arc<Semaphore>, Arc<[u16]>)>,
) {
    let Ok(_permit) = semaphore.acquire_owned().await else {
        return;
    };
    let set = |apply: &dyn Fn(&mut LanDevice)| {
        inner.with(id, |scan| {
            if let Some(device) = scan.v4.get_mut(&ip) {
                apply(device);
                device.hostname = best_name(device);
            }
        });
    };
    let dns = async {
        let Some(resolver) = resolver else { return };
        if let Some(name) = query_ptr(SocketAddr::new(resolver, 53), ip.into(), true).await {
            set(&|d| d.dns_name = Some(name.clone()));
        }
    };
    let mdns = async {
        if let Some(name) = query_ptr(SocketAddr::new(ip.into(), 5353), ip.into(), false).await {
            set(&|d| d.mdns_name = Some(name.clone()));
        }
    };
    let netbios = async {
        if let Some(info) = query_netbios(ip).await {
            set(&|d| {
                d.netbios_name = Some(info.name.clone());
                d.netbios_group = info.group.clone();
            });
        }
    };
    let open = async {
        let Some((connects, list)) = connects else {
            return;
        };
        // a live scan checks the ports of a device once
        let known = inner
            .with(id, |scan| {
                scan.v4.get(&ip).is_some_and(|d| d.open_ports.is_some())
            })
            .unwrap_or(true);
        if known {
            return;
        }
        let found = ports::open_ports(ip, connects, &list).await;
        set(&|d| d.open_ports = Some(found.clone()));
    };
    tokio::join!(dns, mdns, netbios, open);
    inner.with(id, |scan| scan.lookups_done += 1);
}

/// Sends `request` to `to` and returns the first answer `parse` accepts, within the time limit.
async fn ask_udp<T>(
    to: SocketAddr,
    request: &[u8],
    parse: impl Fn(&[u8]) -> Option<T>,
) -> Option<T> {
    let local: SocketAddr = if to.is_ipv4() {
        (Ipv4Addr::UNSPECIFIED, 0).into()
    } else {
        (Ipv6Addr::UNSPECIFIED, 0).into()
    };
    let socket = UdpSocket::bind(local).await.ok()?;
    socket.send_to(request, to).await.ok()?;
    let mut buf = [0u8; 1500];
    tokio::time::timeout(LOOKUP_TIMEOUT, async {
        loop {
            let (len, from) = socket.recv_from(&mut buf).await.ok()?;
            if from.ip() != to.ip() {
                continue;
            }
            if let Some(answer) = parse(&buf[..len]) {
                return Some(answer);
            }
        }
    })
    .await
    .ok()
    .flatten()
}

async fn query_ptr(server: SocketAddr, ip: IpAddr, check_id: bool) -> Option<String> {
    let qid = query_id();
    let query = dns::ptr_query(qid, &dns::reverse_name(ip));
    ask_udp(server, &query, |buf| {
        dns::parse_ptr_answer(buf, check_id.then_some(qid))
    })
    .await
}

async fn query_netbios(ip: Ipv4Addr) -> Option<netbios::NetbiosInfo> {
    let qid = query_id();
    ask_udp(
        SocketAddr::from((ip, 137)),
        &netbios::status_request(qid),
        |buf| netbios::parse_status(buf, qid),
    )
    .await
}

/// Asks all IPv6 nodes of the link for an echo, then maps the NDP table to the devices by MAC.
async fn discover_v6(inner: Arc<Inner>, plan: Plan) {
    let id = plan.id;
    let Some(index) = plan.interface.index else {
        return;
    };
    let mut sockets = Vec::new();
    let all_nodes: Ipv6Addr = Ipv6Addr::new(0xff02, 0, 0, 0, 0, 0, 0, 1);
    let to = SocketAddr::V6(std::net::SocketAddrV6::new(all_nodes, 0, 0, index));
    for source in &plan.interface.ipv6 {
        match icmp::open_v6(*source, index) {
            Ok(socket) => {
                let _ = socket.send_to(&icmp::echo_request_v6(1, 1), to).await;
                sockets.push(socket);
            }
            Err(e) => log::debug!("no ICMPv6 socket for {source}: {e}"),
        }
    }
    if sockets.is_empty() {
        return;
    }
    // the answers resolve our address first; the system keeps their link-layer address
    tokio::time::sleep(IPV6_LISTEN).await;
    drop(sockets);
    let table = neighbors::read_ndp(&plan.interface.name).await;
    inner.with(id, |scan| {
        let by_mac: HashMap<String, Ipv4Addr> = scan
            .v4
            .iter()
            .filter_map(|(ip, d)| d.mac.clone().map(|m| (m, *ip)))
            .collect();
        for n in table {
            if plan.mac.as_deref() == Some(n.mac.as_str()) {
                continue; // this computer's own addresses are known
            }
            if let Some(ip) = by_mac.get(&n.mac) {
                if let Some(device) = scan.v4.get_mut(ip) {
                    add_ipv6(device, n.ip);
                }
                continue;
            }
            let device = scan.v6_only.entry(n.mac.clone()).or_insert_with(|| {
                let mut d = LanDevice::default();
                Scan::set_mac(&mut d, &n.mac);
                d
            });
            add_ipv6(device, n.ip);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::testing::Recorder;

    fn iface(name: &str, ip: &str) -> NetInterface {
        NetInterface {
            name: name.into(),
            index: Some(1),
            ipv4: ip.parse().unwrap(),
            prefix: 24,
            ipv6: Vec::new(),
        }
    }

    #[test]
    fn picks_the_requested_then_the_default_interface() {
        let list = [iface("en0", "192.168.1.2"), iface("en7", "10.0.0.2")];
        assert_eq!(
            pick_interface(&list, Some("en7"), Some("en0"))
                .unwrap()
                .name,
            "en7"
        );
        assert_eq!(
            pick_interface(&list, None, Some("en7")).unwrap().name,
            "en7"
        );
        assert_eq!(
            pick_interface(&list, None, Some("utun3")).unwrap().name,
            "en0"
        );
        assert_eq!(pick_interface(&list, None, None).unwrap().name, "en0");
        assert_eq!(
            pick_interface(&list, Some("en9"), None).unwrap_err().code,
            ErrorCode::InvalidInput
        );
        assert_eq!(
            pick_interface(&[], None, None).unwrap_err().code,
            ErrorCode::NetworkError
        );
    }

    #[test]
    fn the_best_name_is_dns_then_mdns_then_netbios() {
        let mut d = LanDevice {
            netbios_name: Some("NAS".into()),
            ..LanDevice::default()
        };
        assert_eq!(best_name(&d).as_deref(), Some("NAS"));
        d.mdns_name = Some("nas.local".into());
        assert_eq!(best_name(&d).as_deref(), Some("nas.local"));
        d.dns_name = Some("nas.fritz.box".into());
        assert_eq!(best_name(&d).as_deref(), Some("nas.fritz.box"));
    }

    #[test]
    fn sorts_ipv6_addresses_into_local_and_global() {
        let mut d = LanDevice::default();
        add_ipv6(&mut d, "fe80::1".parse().unwrap());
        add_ipv6(&mut d, "2003:de::5".parse().unwrap());
        add_ipv6(&mut d, "fe80::1".parse().unwrap());
        assert_eq!(d.ipv6_local, ["fe80::1"]);
        assert_eq!(d.ipv6_global, ["2003:de::5"]);
    }

    #[test]
    fn devices_get_vendor_gateway_flag_and_progress() {
        let mut scan = Scan {
            gateway: Some("192.168.178.1".parse().unwrap()),
            ..Scan::default()
        };
        scan.state.phase = LanPhase::Resolving;
        let (d, added) = scan.device("192.168.178.1".parse().unwrap());
        assert!(added && d.is_gateway);
        Scan::set_mac(d, "DC:39:6F:4C:F5:4C");
        assert!(d.vendor.is_some());
        let (d, added) = scan.device("192.168.178.9".parse().unwrap());
        assert!(added && !d.is_gateway);
        Scan::set_mac(d, "DE:39:6F:4C:F5:4C");
        assert!(d.random_mac && d.vendor.is_none());
        assert!(!scan.device("192.168.178.1".parse().unwrap()).1);
        scan.lookups_total = 4;
        scan.lookups_done = 2;
        let state = scan.snapshot();
        assert_eq!(state.devices.len(), 2);
        assert!((state.progress - 0.8).abs() < 1e-9);
    }

    #[tokio::test]
    async fn stop_and_clear_report_the_state() {
        let recorder = Arc::new(Recorder::default());
        let service = LanService::new(recorder.clone());
        assert_eq!(service.state().phase, LanPhase::Idle);
        assert_eq!(service.stop().phase, LanPhase::Idle);
        let cleared = service.clear();
        assert!(cleared.devices.is_empty());
        let events = recorder.events.lock().unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].0, EVENT_STATE);
        assert_eq!(events[0].1["phase"], "idle");
    }

    #[tokio::test]
    async fn port_scans_a_device_of_the_list_and_keeps_its_open_ports() {
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
            .await
            .unwrap();
        let open = listener.local_addr().unwrap().port();
        let service = LanService::new(Arc::new(Recorder::default()));
        let spec = PortScanSpec::List {
            list: open.to_string(),
        };
        let error = service
            .port_scan_start("127.0.0.1", &spec)
            .await
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidInput);

        service.inner.lock().device(Ipv4Addr::LOCALHOST);
        let started = service.port_scan_start("127.0.0.1", &spec).await.unwrap();
        assert!(started.running && started.total == 1);
        let deadline = Instant::now() + Duration::from_secs(5);
        let ports = loop {
            let ports = service.state().devices[0].open_ports.clone();
            if ports.is_some() || Instant::now() > deadline {
                break ports;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        };
        assert_eq!(ports, Some(vec![open]));
        assert!(!service.port_scan_state().running);
        drop(listener);
    }

    #[tokio::test]
    async fn refuses_to_scan_where_it_is_not_supported() {
        if LanService::supported() {
            return;
        }
        let service = LanService::new(Arc::new(Recorder::default()));
        let error = service.start(LanScanOptions::default()).await.unwrap_err();
        assert_eq!(error.code, ErrorCode::Unsupported);
    }

    /// Scans the real network (`cargo test -- --ignored real_scan --nocapture`).
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "scans the local network"]
    async fn real_scan() {
        let recorder = Arc::new(Recorder::default());
        let service = LanService::new(recorder.clone());
        let started = Instant::now();
        service
            .start(LanScanOptions {
                ports: true,
                ..LanScanOptions::default()
            })
            .await
            .unwrap();
        loop {
            tokio::time::sleep(Duration::from_millis(200)).await;
            if service.state().phase == LanPhase::Done {
                break;
            }
        }
        let state = service.state();
        println!("{:?} in {:?}", state.network, started.elapsed());
        for d in &state.devices {
            println!(
                "{:<16} {:<18} {:<5} {:<30} {:<30} {:?} {:?} {:?}",
                d.ipv4.as_deref().unwrap_or("–"),
                d.mac.as_deref().unwrap_or("–"),
                d.ping_ms.map_or("–".into(), |p| format!("{p}")),
                d.hostname.as_deref().unwrap_or("–"),
                d.vendor.as_deref().unwrap_or("–"),
                d.mdns_name,
                d.netbios_name,
                d.ipv6_local,
            );
            println!("{:<16} ports {:?}", "", d.open_ports);
        }
        println!("hints: {:?}", state.hints);
        assert!(!state.devices.is_empty());
    }
}
