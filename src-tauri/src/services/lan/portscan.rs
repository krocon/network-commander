//! The port scan of one device: a TCP connect to every port of a list (no root, nothing sent but
//! the handshake), a fixed number of connects at a time, progress at most every 150 ms as
//! `lan://ports`. One port scan runs at a time; a new one ends the one before.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::net::TcpStream;
use tokio::task::{JoinHandle, JoinSet};

use crate::error::{AppError, AppResult};
use crate::models::{now_ms, PortScanSpec, PortScanState};
use crate::services::lan::nmap_ports::TOP_TCP_PORTS;
use crate::services::lan::ports::MAX_EXTRA_PORTS;
use crate::services::Notifier;

pub const EVENT_PORTS: &str = "lan://ports";

/// Connects open at the same time (macOS allows an app 256 files by default).
const WORKERS: usize = 128;
const CONNECT_TIMEOUT: Duration = Duration::from_millis(700);
const EMIT_EVERY: Duration = Duration::from_millis(150);
/// Entries of a port list (`1-100` is one entry).
const MAX_LIST_ENTRIES: usize = 200;

/// `80, 443, 1000-1100` → the ports, sorted, each once.
pub fn parse_list(text: &str) -> AppResult<Vec<u16>> {
    let entries: Vec<&str> = text
        .split([',', ';', ' ', '\n'])
        .map(str::trim)
        .filter(|e| !e.is_empty())
        .collect();
    if entries.is_empty() {
        return Err(AppError::invalid(crate::tr!(
            de: "keine Ports angegeben",
            en: "no ports given",
            fr: "aucun port indiqué",
            es: "no se indicaron puertos",
            pl: "nie podano portów",
            ru: "порты не указаны",
        )));
    }
    if entries.len() > MAX_LIST_ENTRIES {
        return Err(AppError::invalid(crate::tr!(
            de: "höchstens {MAX_LIST_ENTRIES} Einträge",
            en: "at most {MAX_LIST_ENTRIES} entries",
            fr: "au maximum {MAX_LIST_ENTRIES} entrées",
            es: "como máximo {MAX_LIST_ENTRIES} entradas",
            pl: "maksymalnie {MAX_LIST_ENTRIES} wpisów",
            ru: "не более {MAX_LIST_ENTRIES} записей",
        )));
    }
    let port = |v: &str| -> AppResult<u16> {
        v.trim()
            .parse::<u16>()
            .ok()
            .filter(|p| *p > 0)
            .ok_or_else(|| {
                AppError::invalid(crate::tr!(
                    de: "„{v}“ ist kein Port (1–65535)",
                    en: "“{v}” is no port (1–65535)",
                    fr: "« {v} » n’est pas un port valide (1–65535)",
                    es: "«{v}» no es un puerto válido (1–65535)",
                    pl: "„{v}” nie jest prawidłowym portem (1–65535)",
                    ru: "«{v}» не является портом (1–65535)",
                ))
            })
    };
    let mut out = Vec::new();
    for entry in entries {
        match entry.split_once('-') {
            Some((a, b)) => {
                let (a, b) = (port(a)?, port(b)?);
                if a > b {
                    return Err(AppError::invalid(crate::tr!(
                        de: "„{entry}“: Anfang nach Ende",
                        en: "“{entry}”: start after end",
                        fr: "« {entry} » : début supérieur à la fin",
                        es: "«{entry}»: inicio mayor que el final",
                        pl: "„{entry}”: początek większy niż koniec",
                        ru: "«{entry}»: начало больше конца",
                    )));
                }
                out.extend(a..=b);
            }
            None => out.push(port(entry)?),
        }
    }
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

/// The ports of a spec and how it reads.
pub fn ports_of(spec: &PortScanSpec) -> AppResult<(Vec<u16>, String)> {
    match spec {
        PortScanSpec::Common { top, extra } => {
            let top = usize::from(*top).clamp(1, TOP_TCP_PORTS.len());
            let mut ports = TOP_TCP_PORTS[..top].to_vec();
            let before = ports.len();
            ports.extend(
                extra
                    .iter()
                    .copied()
                    .filter(|p| *p > 0)
                    .take(MAX_EXTRA_PORTS),
            );
            ports.sort_unstable();
            ports.dedup();
            let learned = ports.len() - before;
            let mut label = common_ports_label(top);
            if learned > 0 {
                label += &learned_ports_suffix(learned);
            }
            Ok((ports, label))
        }
        PortScanSpec::All => Ok((
            (1..=u16::MAX).collect(),
            crate::tr!(
                de: "alle Ports",
                en: "all ports",
                fr: "tous les ports",
                es: "todos los puertos",
                pl: "wszystkie porty",
                ru: "все порты",
            ),
        )),
        PortScanSpec::List { list } => {
            let ports = parse_list(list)?;
            Ok((ports, list.trim().to_owned()))
        }
    }
}

fn slavic_few(n: usize) -> bool {
    let m10 = n % 10;
    let m100 = n % 100;
    (2..=4).contains(&m10) && !(12..=14).contains(&m100)
}

fn common_ports_label(top: usize) -> String {
    if top == 1 {
        return crate::tr!(
            de: "der häufigste Port",
            en: "the most common port",
            fr: "le port le plus courant",
            es: "el puerto más común",
            pl: "najczęstszy port",
            ru: "самый частый порт",
        );
    }
    match crate::i18n::current() {
        crate::i18n::Locale::De => format!("die {top} häufigsten Ports"),
        crate::i18n::Locale::En => format!("the {top} most common ports"),
        crate::i18n::Locale::Fr => format!("les {top} ports les plus courants"),
        crate::i18n::Locale::Es => format!("los {top} puertos más comunes"),
        crate::i18n::Locale::Pl => {
            if slavic_few(top) {
                format!("{top} najczęstsze porty")
            } else {
                format!("{top} najczęstszych portów")
            }
        }
        crate::i18n::Locale::Ru => {
            if top % 10 == 1 && top % 100 != 11 {
                format!("{top} самый частый порт")
            } else if slavic_few(top) {
                format!("{top} самых частых порта")
            } else {
                format!("{top} самых частых портов")
            }
        }
    }
}

fn learned_ports_suffix(learned: usize) -> String {
    match crate::i18n::current() {
        crate::i18n::Locale::De => {
            if learned == 1 {
                " und 1 gelernter".to_owned()
            } else {
                format!(" und {learned} gelernte")
            }
        }
        crate::i18n::Locale::En => format!(" and {learned} learned"),
        crate::i18n::Locale::Fr => format!(" et {learned} appris"),
        crate::i18n::Locale::Es => {
            if learned == 1 {
                " y 1 aprendido".to_owned()
            } else {
                format!(" y {learned} aprendidos")
            }
        }
        crate::i18n::Locale::Pl => {
            if learned == 1 {
                " i 1 zapamiętany".to_owned()
            } else if slavic_few(learned) {
                format!(" i {learned} zapamiętane")
            } else {
                format!(" i {learned} zapamiętanych")
            }
        }
        crate::i18n::Locale::Ru => {
            if learned % 10 == 1 && learned % 100 != 11 {
                format!(" и {learned} изученный")
            } else {
                format!(" и {learned} изученных")
            }
        }
    }
}

struct Inner {
    notifier: Arc<dyn Notifier>,
    state: Mutex<PortScanState>,
    task: Mutex<Option<JoinHandle<()>>>,
    next_id: AtomicU64,
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, PortScanState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn emit(&self) {
        let snapshot = self.lock().clone();
        match serde_json::to_value(&snapshot) {
            Ok(value) => self.notifier.emit(EVENT_PORTS, value),
            Err(e) => log::warn!("port scan state not sent: {e}"),
        }
    }

    fn abort(&self) -> bool {
        let task = self.task.lock().unwrap_or_else(|e| e.into_inner()).take();
        task.map(|t| {
            t.abort();
        })
        .is_some()
    }
}

#[derive(Clone)]
pub struct PortScanner {
    inner: Arc<Inner>,
}

impl PortScanner {
    pub fn new(notifier: Arc<dyn Notifier>) -> Self {
        Self {
            inner: Arc::new(Inner {
                notifier,
                state: Mutex::new(PortScanState::default()),
                task: Mutex::new(None),
                next_id: AtomicU64::new(1),
            }),
        }
    }

    pub fn state(&self) -> PortScanState {
        self.inner.lock().clone()
    }

    /// Scans `ports` of `ip`; `finished` gets the open ports when all were tried.
    /// Async so that it can only be called on the runtime: it spawns the scan there (a sync
    /// Tauri command runs on the main thread, where `tokio::spawn` panics).
    pub async fn start(
        &self,
        ip: Ipv4Addr,
        ports: Vec<u16>,
        label: String,
        finished: impl FnOnce(Vec<u16>) + Send + 'static,
    ) -> PortScanState {
        self.inner.abort();
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        *self.inner.lock() = PortScanState {
            scan_id: id,
            ip: Some(ip.to_string()),
            label,
            total: ports.len() as u32,
            running: true,
            started_at: Some(now_ms()),
            ..PortScanState::default()
        };
        log::info!("port scan {id}: {ip}, {} ports", ports.len());
        let task = tokio::spawn(run(self.inner.clone(), id, ip, ports, finished));
        *self.inner.task.lock().unwrap_or_else(|e| e.into_inner()) = Some(task);
        self.inner.emit();
        self.state()
    }

    /// Ends the running port scan; what it found stays.
    pub fn stop(&self) -> PortScanState {
        if self.inner.abort() {
            let mut state = self.inner.lock();
            if state.running {
                state.running = false;
                state.stopped = true;
                state.finished_at = Some(now_ms());
            }
        }
        self.inner.emit();
        self.state()
    }

    pub fn shutdown(&self) {
        self.inner.abort();
    }
}

async fn run(
    inner: Arc<Inner>,
    id: u64,
    ip: Ipv4Addr,
    ports: Vec<u16>,
    finished: impl FnOnce(Vec<u16>) + Send + 'static,
) {
    let ports = Arc::new(ports);
    let next = Arc::new(AtomicUsize::new(0));
    let done = Arc::new(AtomicU32::new(0));
    let open: Arc<Mutex<Vec<u16>>> = Arc::default();
    let mut workers = JoinSet::new();
    for _ in 0..WORKERS.min(ports.len()) {
        let (ports, next, done, open) = (ports.clone(), next.clone(), done.clone(), open.clone());
        workers.spawn(async move {
            loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(&port) = ports.get(i) else { break };
                let addr = SocketAddr::from((ip, port));
                if let Ok(Ok(_stream)) =
                    tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(addr)).await
                {
                    open.lock().unwrap_or_else(|e| e.into_inner()).push(port);
                }
                done.fetch_add(1, Ordering::Relaxed);
            }
        });
    }
    let update = |running: bool| {
        let mut found = open.lock().unwrap_or_else(|e| e.into_inner()).clone();
        found.sort_unstable();
        let mut state = inner.lock();
        if state.scan_id != id {
            return found;
        }
        state.done = done.load(Ordering::Relaxed);
        state.open = found.clone();
        state.running = running;
        if !running {
            state.finished_at = Some(now_ms());
        }
        found
    };
    let mut tick = tokio::time::interval(EMIT_EVERY);
    loop {
        tokio::select! {
            joined = workers.join_next() => {
                if joined.is_none() {
                    break;
                }
            }
            _ = tick.tick() => {
                update(true);
                inner.emit();
            }
        }
    }
    let found = update(false);
    inner.emit();
    log::info!("port scan {id}: {ip} open {found:?}");
    finished(found);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::services::testing::Recorder;
    use tokio::net::TcpListener;

    #[test]
    fn reads_port_lists() {
        assert_eq!(
            parse_list("80, 443, 1000-1003").unwrap(),
            [80, 443, 1000, 1001, 1002, 1003]
        );
        assert_eq!(parse_list("22;22 8006").unwrap(), [22, 8006]);
        for bad in ["", "0", "65536", "80-70", "http", "1-", "-5"] {
            assert!(parse_list(bad).is_err(), "{bad}");
        }
        let many = (1..=201)
            .map(|p| p.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(parse_list(&many).is_err());
    }

    #[test]
    fn specs_give_ports_and_a_label() {
        let (ports, label) = ports_of(&PortScanSpec::Common {
            top: 1000,
            extra: vec![],
        })
        .unwrap();
        assert_eq!(label, "die 1000 häufigsten Ports");
        assert_eq!(ports.len(), 1000);
        assert!(ports.contains(&80) && ports.contains(&22) && ports.contains(&3389));
        assert!(ports.windows(2).all(|w| w[0] < w[1]));
        let (ports, label) = ports_of(&PortScanSpec::Common {
            top: 0,
            extra: vec![],
        })
        .unwrap();
        assert_eq!((ports, label.as_str()), (vec![80], "der häufigste Port"));
        let (ports, _) = ports_of(&PortScanSpec::Common {
            top: u16::MAX,
            extra: vec![],
        })
        .unwrap();
        assert_eq!(ports.len(), TOP_TCP_PORTS.len());
        // learned ports come on top; those already in the list count once
        let (ports, label) = ports_of(&PortScanSpec::Common {
            top: 3,
            extra: vec![80, 0, 3128, 111],
        })
        .unwrap();
        assert_eq!(ports, vec![23, 80, 111, 443, 3128]);
        assert_eq!(label, "die 3 häufigsten Ports und 2 gelernte");
        assert_eq!(ports_of(&PortScanSpec::All).unwrap().0.len(), 65535);
        let (ports, label) = ports_of(&PortScanSpec::List {
            list: " 22, 80 ".into(),
        })
        .unwrap();
        assert_eq!((ports, label.as_str()), (vec![22, 80], "22, 80"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn scans_ports_and_reports_progress() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let open = listener.local_addr().unwrap().port();
        let closed = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let closed_port = closed.local_addr().unwrap().port();
        drop(closed);
        let recorder = Arc::new(Recorder::default());
        let scanner = PortScanner::new(recorder.clone());
        let (tx, rx) = tokio::sync::oneshot::channel();
        let first = scanner
            .start(
                Ipv4Addr::LOCALHOST,
                vec![open, closed_port],
                "test".into(),
                move |found| {
                    let _ = tx.send(found);
                },
            )
            .await;
        assert!(first.running && first.total == 2);
        let found = rx.await.unwrap();
        assert_eq!(found, [open]);
        let state = scanner.state();
        assert!(!state.running && state.done == 2 && state.finished_at.is_some());
        let events = recorder.events.lock().unwrap();
        assert!(events.iter().all(|(name, _)| *name == EVENT_PORTS));
        assert_eq!(events.last().unwrap().1["open"], serde_json::json!([open]));
        drop(listener);
    }

    #[tokio::test]
    async fn stop_keeps_what_was_found() {
        let scanner = PortScanner::new(Arc::new(Recorder::default()));
        // a documentation address: the connects hang until the time limit
        let ip = Ipv4Addr::new(192, 0, 2, 1);
        scanner
            .start(ip, (1..=2000).collect(), "x".into(), |_| {})
            .await;
        let state = scanner.stop();
        assert!(!state.running && state.stopped);
        // a second stop changes nothing
        assert!(scanner.stop().stopped);
    }

    /// All ports of a real device (`NC_PORTSCAN_IP=192.168.178.4 cargo test --lib real_port_scan
    /// -- --ignored --nocapture`).
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "scans a device of the local network"]
    async fn real_port_scan() {
        let Ok(ip) = std::env::var("NC_PORTSCAN_IP") else {
            return;
        };
        let scanner = PortScanner::new(Arc::new(Recorder::default()));
        let (tx, rx) = tokio::sync::oneshot::channel();
        let started = std::time::Instant::now();
        scanner
            .start(
                ip.parse().unwrap(),
                (1..=u16::MAX).collect(),
                "all".into(),
                move |found| {
                    let _ = tx.send(found);
                },
            )
            .await;
        let found = rx.await.unwrap();
        println!("{ip}: {found:?} in {:?}", started.elapsed());
    }
}
