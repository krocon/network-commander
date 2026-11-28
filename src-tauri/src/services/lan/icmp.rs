//! ICMP echo (ping) over datagram sockets: no root needed on macOS (and on Linux when
//! `net.ipv4.ping_group_range` allows it). Packets are built and read here; the sockets come from
//! [`open_v4`] / [`open_v6`] as tokio `UdpSocket`s, which is what a datagram ICMP socket is.

use socket2::{Domain, Protocol, Socket, Type};
use std::io;
use std::net::{Ipv6Addr, SocketAddr, SocketAddrV6};

/// Marks our echo requests; replies without it belong to someone else's ping.
pub const MAGIC: &[u8; 8] = b"nc-lan\x00\x01";

const ECHO_REQUEST_V4: u8 = 8;
const ECHO_REPLY_V4: u8 = 0;
const ECHO_REQUEST_V6: u8 = 128;
const ECHO_REPLY_V6: u8 = 129;

/// The Internet checksum (RFC 1071).
pub fn checksum(data: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    for chunk in data.chunks(2) {
        let word = u16::from_be_bytes([chunk[0], *chunk.get(1).unwrap_or(&0)]);
        sum += u32::from(word);
    }
    while sum > 0xffff {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

fn echo_request(kind: u8, id: u16, seq: u16) -> Vec<u8> {
    let mut packet = vec![kind, 0, 0, 0];
    packet.extend_from_slice(&id.to_be_bytes());
    packet.extend_from_slice(&seq.to_be_bytes());
    packet.extend_from_slice(MAGIC);
    packet
}

/// An ICMPv4 echo request with its checksum.
pub fn echo_request_v4(id: u16, seq: u16) -> Vec<u8> {
    let mut packet = echo_request(ECHO_REQUEST_V4, id, seq);
    let sum = checksum(&packet);
    packet[2..4].copy_from_slice(&sum.to_be_bytes());
    packet
}

/// An ICMPv6 echo request; the kernel fills in the checksum (it covers the IPv6 pseudo header).
pub fn echo_request_v6(id: u16, seq: u16) -> Vec<u8> {
    echo_request(ECHO_REQUEST_V6, id, seq)
}

/// The sequence number of one of our echo replies. macOS hands IPv4 datagrams over with their IP
/// header, Linux without; both are read. Linux replaces the identifier with its own, so only the
/// payload tells our replies apart.
pub fn parse_echo_reply(buf: &[u8], v6: bool) -> Option<u16> {
    let icmp = if !v6 && buf.first().is_some_and(|b| b >> 4 == 4) {
        let header = usize::from(buf[0] & 0x0f) * 4;
        buf.get(header..)?
    } else {
        buf
    };
    let expected = if v6 { ECHO_REPLY_V6 } else { ECHO_REPLY_V4 };
    if icmp.len() < 8 + MAGIC.len() || icmp[0] != expected || &icmp[8..8 + MAGIC.len()] != MAGIC {
        return None;
    }
    Some(u16::from_be_bytes([icmp[6], icmp[7]]))
}

fn into_tokio(socket: Socket) -> io::Result<tokio::net::UdpSocket> {
    // a whole /22 may answer at once; the default buffer of ICMP sockets holds about 100 replies
    let _ = socket.set_recv_buffer_size(1 << 20);
    socket.set_nonblocking(true)?;
    tokio::net::UdpSocket::from_std(socket.into())
}

/// A datagram ICMPv4 socket.
pub fn open_v4() -> io::Result<tokio::net::UdpSocket> {
    into_tokio(Socket::new(
        Domain::IPV4,
        Type::DGRAM,
        Some(Protocol::ICMPV4),
    )?)
}

/// A datagram ICMPv6 socket bound to `source` (link-local needs the interface index as zone), its
/// multicast leaving through interface `index`.
pub fn open_v6(source: Ipv6Addr, index: u32) -> io::Result<tokio::net::UdpSocket> {
    let socket = Socket::new(Domain::IPV6, Type::DGRAM, Some(Protocol::ICMPV6))?;
    socket.set_multicast_if_v6(index)?;
    let zone = if super::network::is_link_local_v6(&source) {
        index
    } else {
        0
    };
    socket.bind(&SocketAddr::V6(SocketAddrV6::new(source, 0, 0, zone)).into())?;
    into_tokio(socket)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_echo_requests_with_a_valid_checksum() {
        let packet = echo_request_v4(0x1234, 7);
        assert_eq!(packet[0], 8);
        assert_eq!(&packet[4..8], &[0x12, 0x34, 0, 7]);
        // a packet with its checksum sums to zero
        assert_eq!(checksum(&packet), 0);
        let v6 = echo_request_v6(1, 2);
        assert_eq!(v6[0], 128);
        assert_eq!(&v6[2..4], &[0, 0]);
    }

    #[test]
    fn known_checksum() {
        // RFC 1071 example words 0001 f203 f4f5 f6f7 sum to ddf2, complement 220d
        assert_eq!(
            checksum(&[0x00, 0x01, 0xf2, 0x03, 0xf4, 0xf5, 0xf6, 0xf7]),
            0x220d
        );
        assert_eq!(checksum(&[0xff]), !0xff00);
    }

    #[test]
    fn reads_replies_with_and_without_ip_header() {
        let mut reply = echo_request_v4(1, 42);
        reply[0] = 0;
        assert_eq!(parse_echo_reply(&reply, false), Some(42));

        let mut with_header = vec![
            0x45, 0, 0, 0, 0, 0, 0, 0, 64, 1, 0, 0, 10, 0, 0, 1, 10, 0, 0, 2,
        ];
        with_header.extend_from_slice(&reply);
        assert_eq!(parse_echo_reply(&with_header, false), Some(42));

        let mut v6 = echo_request_v6(1, 9);
        v6[0] = 129;
        assert_eq!(parse_echo_reply(&v6, true), Some(9));
    }

    #[test]
    fn ignores_foreign_packets() {
        // a request, not a reply
        assert_eq!(parse_echo_reply(&echo_request_v4(1, 1), false), None);
        // someone else's ping
        let mut foreign = echo_request_v4(1, 1);
        foreign[0] = 0;
        foreign[8] = b'X';
        assert_eq!(parse_echo_reply(&foreign, false), None);
        assert_eq!(parse_echo_reply(&[0, 0, 0], false), None);
        assert_eq!(parse_echo_reply(&[0x45], false), None);
    }
}
