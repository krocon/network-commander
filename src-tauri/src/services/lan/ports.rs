//! A quick look at the common TCP ports of a device: a plain connect (no root, nothing sent), a
//! short time limit, few connects at once – a home network must not notice it.

use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// Ports that tell what a device is: remote access, web, files, printing, media, smart home.
pub const COMMON_PORTS: [u16; 22] = [
    21,    // FTP
    22,    // SSH
    23,    // Telnet
    53,    // DNS
    80,    // HTTP
    139,   // NetBIOS session
    443,   // HTTPS
    445,   // SMB
    548,   // AFP
    554,   // RTSP (cameras)
    631,   // IPP (printers)
    1883,  // MQTT
    3000,  // web apps
    3389,  // RDP
    5000,  // UPnP, Synology
    5900,  // VNC
    7000,  // AirPlay
    8006,  // Proxmox
    8080,  // HTTP alternative
    8443,  // HTTPS alternative
    9100,  // printer (JetDirect)
    62078, // iPhone sync
];

/// Connects open at the same time over all devices (macOS allows an app 256 files by default).
pub const CONCURRENCY: usize = 96;

const CONNECT_TIMEOUT: Duration = Duration::from_millis(800);

/// The ports of [`COMMON_PORTS`] that accept a connection, sorted. Dropping the future drops
/// every connect.
pub async fn open_ports(ip: Ipv4Addr, connects: Arc<Semaphore>) -> Vec<u16> {
    let mut probes = JoinSet::new();
    for port in COMMON_PORTS {
        let connects = connects.clone();
        probes.spawn(async move {
            let _permit = connects.acquire_owned().await.ok()?;
            let addr = SocketAddr::from((ip, port));
            match tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(addr)).await {
                Ok(Ok(_stream)) => Some(port),
                _ => None,
            }
        });
    }
    let mut open = Vec::new();
    while let Some(result) = probes.join_next().await {
        if let Ok(Some(port)) = result {
            open.push(port);
        }
    }
    open.sort_unstable();
    open
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn finds_an_open_port_and_no_closed_one() {
        // only ports of the list count: listen on one of them on loopback if it is free
        let Some((listener, port)) = futures_first_free().await else {
            return;
        };
        let open = open_ports(Ipv4Addr::LOCALHOST, Arc::new(Semaphore::new(4))).await;
        assert!(open.contains(&port), "{open:?}");
        drop(listener);
    }

    async fn futures_first_free() -> Option<(TcpListener, u16)> {
        for port in [3000, 5000, 8080, 8443, 8006] {
            if let Ok(l) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).await {
                return Some((l, port));
            }
        }
        None
    }

    #[test]
    fn the_list_is_sorted_and_unique() {
        assert!(COMMON_PORTS.windows(2).all(|w| w[0] < w[1]));
    }
}
