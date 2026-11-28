//! Parsers for what TShark prints, free of Tauri: the interface list (`-D`), packet fields
//! (`-T fields`), PDML (`-T pdml`), hex dumps (`-x`), the field catalog (`-G fields`) and the
//! statistic taps (`-z io,phs`, `endpoints`, `conv`, `io,stat`, `plen,tree`, `follow,tcp,raw`).
//! TShark runs with `LC_ALL=C`; still every parser skips lines it does not know.

use crate::models::capture::{
    CaptureInterface, ConversationRow, EndpointRow, ExpertEntry, FilterFieldSuggestion,
    HierarchyNode, InterfaceKind, IoPoint, LengthBucket, PacketRow, ProtocolNode, StreamChunk,
};
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use std::collections::BTreeMap;

// ---- interfaces ----

fn kind_of(name: &str, description: Option<&str>) -> InterfaceKind {
    let text = format!("{} {}", name, description.unwrap_or("")).to_ascii_lowercase();
    if text.contains("loopback") || name == "lo" || name == "lo0" {
        InterfaceKind::Loopback
    } else if text.contains("wi-fi")
        || text.contains("wlan")
        || text.contains("wireless")
        || text.contains("802.11")
        || name.starts_with("wl")
    {
        InterfaceKind::Wifi
    } else if text.contains("bluetooth") {
        InterfaceKind::Bluetooth
    } else if ["dump", "randpkt", "sdjournal", "etw"]
        .iter()
        .any(|x| name.contains(x))
    {
        InterfaceKind::Extcap
    } else if [
        "utun", "tun", "tap", "bridge", "docker", "veth", "vmnet", "awdl", "llw", "anpi", "ap",
    ]
    .iter()
    .any(|x| name.starts_with(x))
    {
        InterfaceKind::Virtual
    } else if name.starts_with("en")
        || name.starts_with("eth")
        || text.contains("ethernet")
        || text.contains("lan")
    {
        InterfaceKind::Ethernet
    } else {
        InterfaceKind::Other
    }
}

/// `1. en0 (Wi-Fi)` per line.
pub fn parse_interfaces(text: &str) -> Vec<CaptureInterface> {
    text.lines()
        .filter_map(|line| {
            let (index, rest) = line.trim().split_once(". ")?;
            let index: u32 = index.trim().parse().ok()?;
            let rest = rest.trim();
            let (name, description) = match rest.find(" (") {
                Some(at) if rest.ends_with(')') => (
                    rest[..at].trim().to_owned(),
                    Some(rest[at + 2..rest.len() - 1].trim().to_owned()),
                ),
                _ => (rest.to_owned(), None),
            };
            if name.is_empty() {
                return None;
            }
            let kind = kind_of(&name, description.as_deref());
            Some(CaptureInterface {
                index,
                name,
                description,
                kind,
            })
        })
        .collect()
}

// ---- packet fields ----

/// Fields of a table row, in this order; `protocol` and `info` are replaced by the column
/// fields the installed TShark knows (see `PacketColumns`).
pub const ROW_FIELDS: [&str; 21] = [
    "frame.number",
    "frame.time_relative",
    "frame.time_epoch",
    "ip.src",
    "ipv6.src",
    "eth.src",
    "ip.dst",
    "ipv6.dst",
    "eth.dst",
    "@protocol",
    "frame.len",
    "@info",
    "tcp.flags.str",
    "tcp.srcport",
    "udp.srcport",
    "tcp.dstport",
    "udp.dstport",
    "tcp.stream",
    "frame.protocols",
    "arp.src.proto_ipv4",
    "arp.dst.proto_ipv4",
];

/// The names of the protocol and info column fields: `_ws.col.protocol` (4.2+) or
/// `_ws.col.Protocol` (older); `None` when the catalog has neither (then derived).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PacketColumns {
    pub protocol: Option<String>,
    pub info: Option<String>,
}

impl PacketColumns {
    pub fn from_catalog(names: &std::collections::HashSet<String>) -> Self {
        let pick = |candidates: [&str; 2]| {
            candidates
                .iter()
                .find(|c| names.contains(**c))
                .map(|c| (*c).to_owned())
        };
        Self {
            protocol: pick(["_ws.col.protocol", "_ws.col.Protocol"]),
            info: pick(["_ws.col.info", "_ws.col.Info"]),
        }
    }

    /// The `-e` arguments for a row; an unknown column field becomes `frame.number` (ignored).
    pub fn field_args(&self) -> Vec<String> {
        let mut args = Vec::new();
        for f in ROW_FIELDS {
            let name = match f {
                "@protocol" => self.protocol.as_deref().unwrap_or("frame.number"),
                "@info" => self.info.as_deref().unwrap_or("frame.number"),
                other => other,
            };
            args.push("-e".to_owned());
            args.push(name.to_owned());
        }
        args
    }
}

/// Control characters of foreign data become visible placeholders; long texts are cut.
pub fn clean_text(text: &str, max: usize) -> String {
    let mut out: String = text
        .chars()
        .map(|c| if c.is_control() { '\u{fffd}' } else { c })
        .take(max)
        .collect();
    if text.chars().count() > max {
        out.push('…');
    }
    out
}

fn first<'a>(values: &[&'a str]) -> &'a str {
    values
        .iter()
        .map(|v| v.split(',').next().unwrap_or("").trim())
        .find(|v| !v.is_empty())
        .unwrap_or("")
}

/// One line of `-T fields` with [`ROW_FIELDS`].
pub fn parse_packet_line(line: &str, columns: &PacketColumns) -> Option<PacketRow> {
    let f: Vec<&str> = line.trim_end_matches(['\r', '\n']).split('\t').collect();
    if f.len() < ROW_FIELDS.len() {
        return None;
    }
    let number: u32 = f[0].trim().parse().ok()?;
    let protocols = f[18];
    let protocol = match columns.protocol {
        Some(_) if !f[9].trim().is_empty() => f[9].trim().to_owned(),
        _ => protocols
            .rsplit(':')
            .next()
            .unwrap_or("")
            .to_ascii_uppercase(),
    };
    let src_port = first(&[f[13], f[14]]).parse().ok();
    let dst_port = first(&[f[15], f[16]]).parse().ok();
    let info = match columns.info {
        Some(_) => f[11].to_owned(),
        None => match (src_port, dst_port) {
            (Some(a), Some(b)) => format!("{a} → {b}"),
            _ => String::new(),
        },
    };
    Some(PacketRow {
        number,
        time_rel: f[1].trim().parse().unwrap_or(0.0),
        time_epoch: f[2].trim().parse().unwrap_or(0.0),
        source: clean_text(first(&[f[3], f[4], f[19], f[5]]), 128),
        destination: clean_text(first(&[f[6], f[7], f[20], f[8]]), 128),
        protocol: clean_text(&protocol, 32),
        length: f[10].trim().parse().unwrap_or(0),
        info: clean_text(&info, 1024),
        tcp_flags: clean_text(f[12].trim(), 32),
        src_port,
        dst_port,
        tcp_stream: f[17].trim().parse().ok(),
        marked: false,
        comment: None,
    })
}

/// PCAP (both byte orders, micro- and nanoseconds) and PCAPNG start with these bytes.
pub fn is_capture_file(head: &[u8]) -> bool {
    const MAGICS: [[u8; 4]; 5] = [
        [0xd4, 0xc3, 0xb2, 0xa1],
        [0xa1, 0xb2, 0xc3, 0xd4],
        [0x4d, 0x3c, 0xb2, 0xa1],
        [0xa1, 0xb2, 0x3c, 0x4d],
        [0x0a, 0x0d, 0x0d, 0x0a],
    ];
    head.len() >= 4 && MAGICS.iter().any(|m| head[..4] == m[..])
}

/// `N packets dropped` / `N packets captured` at the end of a capture (stderr).
pub fn parse_dropped(stderr: &str) -> Option<u64> {
    stderr.lines().find_map(|l| {
        let l = l.trim();
        let n = l.strip_suffix(" packets dropped").or_else(|| {
            l.split(" packets dropped")
                .next()
                .filter(|_| l.contains(" packets dropped"))
        })?;
        n.rsplit(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
    })
}

// ---- PDML ----

pub const MAX_PDML_DEPTH: usize = 64;
pub const MAX_PDML_NODES: usize = 20_000;

fn attr(e: &BytesStart, key: &str) -> Option<String> {
    e.attributes().flatten().find_map(|a| {
        (a.key.as_ref() == key)
            .then(|| a.normalized_value(XmlVersion::Implicit1_0).ok())
            .flatten()
            .map(|v| v.into_owned())
    })
}

fn node(e: &BytesStart) -> ProtocolNode {
    let name = attr(e, "name").unwrap_or_default();
    let show = attr(e, "show");
    let showname = attr(e, "showname")
        .filter(|s| !s.is_empty())
        .or_else(|| show.clone())
        .unwrap_or_else(|| name.clone());
    ProtocolNode {
        name: clean_text(&name, 128),
        showname: clean_text(&showname, 1024),
        value: show.map(|v| clean_text(&v, 1024)),
        pos: attr(e, "pos").and_then(|v| v.parse().ok()).unwrap_or(0),
        size: attr(e, "size").and_then(|v| v.parse().ok()).unwrap_or(0),
        children: Vec::new(),
    }
}

/// The layers of the first packet of a PDML document; `geninfo` and hidden fields are left out.
/// Deep or huge documents are cut at the limits, a broken document keeps what was complete.
pub fn parse_pdml(xml: &str) -> Vec<ProtocolNode> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().check_end_names = false;
    let mut stack: Vec<ProtocolNode> = Vec::new();
    let mut layers: Vec<ProtocolNode> = Vec::new();
    let mut skip_depth = 0usize;
    let mut count = 0usize;
    let mut in_packet = false;
    loop {
        let (element, empty) = match reader.read_event() {
            Ok(Event::Start(e)) => (Some(e), false),
            Ok(Event::Empty(e)) => (Some(e), true),
            Ok(Event::End(e)) => {
                let name = e.name();
                let name = name.as_ref();
                if name == "packet" {
                    break;
                }
                if name == "proto" || name == "field" {
                    if skip_depth > 0 {
                        skip_depth -= 1;
                    } else if let Some(done) = stack.pop() {
                        match stack.last_mut() {
                            Some(parent) => parent.children.push(done),
                            None => layers.push(done),
                        }
                    }
                }
                continue;
            }
            Ok(Event::Eof) | Err(_) => break,
            Ok(_) => continue,
        };
        let Some(e) = element else { continue };
        let tag = e.name().as_ref().to_owned();
        if tag == "packet" {
            in_packet = true;
            continue;
        }
        if !in_packet || (tag != "proto" && tag != "field") {
            continue;
        }
        let hidden = attr(&e, "hide").as_deref() == Some("yes")
            || (tag == "proto" && attr(&e, "name").as_deref() == Some("geninfo"));
        if skip_depth > 0 || hidden || stack.len() >= MAX_PDML_DEPTH || count >= MAX_PDML_NODES {
            if !empty {
                skip_depth += 1;
            }
            continue;
        }
        count += 1;
        let n = node(&e);
        if empty {
            match stack.last_mut() {
                Some(parent) => parent.children.push(n),
                None => layers.push(n),
            }
        } else {
            stack.push(n);
        }
    }
    // a cut document: close what is open
    while let Some(done) = stack.pop() {
        match stack.last_mut() {
            Some(parent) => parent.children.push(done),
            None => layers.push(done),
        }
    }
    layers
}

/// The bytes of the first block of a `-x` hex dump (`0000  aa bb …  ascii`).
pub fn parse_hex_dump(text: &str, max: usize) -> (Vec<u8>, bool) {
    let mut bytes = Vec::new();
    let mut started = false;
    let mut truncated = false;
    for line in text.lines() {
        let trimmed = line.trim_end();
        let Some((offset, rest)) = trimmed.split_once("  ") else {
            if started && trimmed.is_empty() {
                break;
            }
            if started && trimmed.ends_with("bytes):") {
                break;
            }
            continue;
        };
        if offset.len() < 4 || !offset.chars().all(|c| c.is_ascii_hexdigit()) {
            if started {
                break;
            }
            continue;
        }
        started = true;
        // the hex part ends at the double blank before the ASCII part
        let hex_part = rest.split("   ").next().unwrap_or("");
        for word in hex_part.split(' ').filter(|w| w.len() == 2) {
            if let Ok(b) = u8::from_str_radix(word, 16) {
                if bytes.len() >= max {
                    truncated = true;
                    break;
                }
                bytes.push(b);
            }
        }
    }
    (bytes, truncated)
}

// ---- field catalog ----

/// `-G fields`: protocols (`P`) and fields (`F`) with name, abbreviation and type.
pub fn parse_fields_catalog(text: &str) -> Vec<FilterFieldSuggestion> {
    text.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\t').collect();
            match parts.first() {
                Some(&"P") if parts.len() >= 3 => Some(FilterFieldSuggestion {
                    name: parts[2].trim().to_owned(),
                    label: parts[1].trim().to_owned(),
                    field_type: "protocol".into(),
                }),
                Some(&"F") if parts.len() >= 4 => Some(FilterFieldSuggestion {
                    name: parts[2].trim().to_owned(),
                    label: parts[1].trim().to_owned(),
                    field_type: parts[3]
                        .trim()
                        .trim_start_matches("FT_")
                        .to_ascii_lowercase(),
                }),
                _ => None,
            }
        })
        .filter(|f| !f.name.is_empty())
        .collect()
}

// ---- statistic taps ----

/// `eth   frames:100 bytes:51200`, indented by two blanks per level.
pub fn parse_phs(text: &str) -> Vec<HierarchyNode> {
    let mut flat: Vec<(usize, HierarchyNode)> = Vec::new();
    for line in text.lines() {
        let Some(at) = line.find("frames:") else {
            continue;
        };
        let indent = line.len() - line.trim_start().len();
        let protocol = line[..at].trim();
        let rest = &line[at..];
        let frames = rest
            .split_whitespace()
            .find_map(|w| w.strip_prefix("frames:"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let bytes = rest
            .split_whitespace()
            .find_map(|w| w.strip_prefix("bytes:"))
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        if !protocol.is_empty() {
            flat.push((
                indent / 2,
                HierarchyNode {
                    protocol: protocol.to_owned(),
                    frames,
                    bytes,
                    percent: 0.0,
                    children: Vec::new(),
                },
            ));
        }
    }
    let total: u64 = flat
        .iter()
        .filter(|(level, _)| *level == 0)
        .map(|(_, n)| n.frames)
        .sum();
    for (_, n) in &mut flat {
        n.percent = if total > 0 {
            n.frames as f64 / total as f64 * 100.0
        } else {
            0.0
        };
    }
    fn build(
        items: &mut std::iter::Peekable<std::vec::IntoIter<(usize, HierarchyNode)>>,
        level: usize,
    ) -> Vec<HierarchyNode> {
        let mut out = Vec::new();
        while let Some((l, _)) = items.peek() {
            if *l < level {
                break;
            }
            let Some((l, mut node)) = items.next() else {
                break;
            };
            if l > level {
                // a level was skipped: hang it below the last one
                if let Some(last) = out.last_mut() {
                    let last: &mut HierarchyNode = last;
                    last.children.push(node);
                }
                continue;
            }
            node.children = build(items, level + 1);
            out.push(node);
        }
        out
    }
    let mut items = flat.into_iter().peekable();
    build(&mut items, 0)
}

/// Numbers of a stat line: `24 kB`, `4120 bytes`, `4120`; units of 1000 as TShark writes them.
fn numbers(words: &[&str]) -> Vec<f64> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < words.len() {
        if let Ok(n) = words[i].parse::<f64>() {
            let factor = match words.get(i + 1).copied() {
                Some("bytes") => Some(1.0),
                Some("kB") => Some(1e3),
                Some("MB") => Some(1e6),
                Some("GB") => Some(1e9),
                Some("TB") => Some(1e12),
                _ => None,
            };
            match factor {
                Some(f) => {
                    out.push(n * f);
                    i += 2;
                }
                None => {
                    out.push(n);
                    i += 1;
                }
            }
        } else {
            i += 1;
        }
    }
    out
}

fn is_rule(line: &str) -> bool {
    let t = line.trim();
    !t.is_empty() && t.chars().all(|c| c == '=' || c == '-')
}

/// `-z endpoints,<layer>`; for TCP/UDP the second word is the port.
pub fn parse_endpoints(text: &str, with_port: bool) -> Vec<EndpointRow> {
    text.lines()
        .filter(|l| !is_rule(l) && !l.contains('|') && !l.starts_with("Filter:"))
        .filter_map(|line| {
            let words: Vec<&str> = line.split_whitespace().collect();
            let address = (*words.first()?).to_owned();
            let (port, rest) = if with_port {
                (words.get(1)?.parse::<u16>().ok(), &words[2..])
            } else {
                (None, &words[1..])
            };
            let n = numbers(rest);
            if n.len() < 6 || address.ends_with(':') {
                return None;
            }
            Some(EndpointRow {
                address: clean_text(&address, 128),
                port,
                packets: n[0] as u64,
                bytes: n[1] as u64,
                tx_packets: n[2] as u64,
                tx_bytes: n[3] as u64,
                rx_packets: n[4] as u64,
                rx_bytes: n[5] as u64,
            })
        })
        .collect()
}

/// `-z conv,<layer>`: `A <-> B  frames bytes  frames bytes  frames bytes  start duration`.
pub fn parse_conversations(text: &str) -> Vec<ConversationRow> {
    text.lines()
        .filter_map(|line| {
            let (a, rest) = line.split_once("<->")?;
            let mut words = rest.split_whitespace();
            let b = words.next()?.to_owned();
            let rest: Vec<&str> = words.collect();
            let n = numbers(&rest);
            if n.len() < 8 {
                return None;
            }
            Some(ConversationRow {
                a: clean_text(a.trim(), 128),
                b: clean_text(&b, 128),
                b_to_a_frames: n[0] as u64,
                b_to_a_bytes: n[1] as u64,
                a_to_b_frames: n[2] as u64,
                a_to_b_bytes: n[3] as u64,
                frames: n[4] as u64,
                bytes: n[5] as u64,
                rel_start: n[6],
                duration: n[7],
            })
        })
        .collect()
}

/// `-z io,stat,<interval>`: `| 0 <> 1 | 60 | 30000 |`; the last row ends at `Dur`.
pub fn parse_io_stat(text: &str) -> Vec<IoPoint> {
    let duration = text.lines().find_map(|l| {
        let t = l.trim().trim_matches('|').trim();
        t.strip_prefix("Duration:")
            .and_then(|r| r.split_whitespace().next())
            .and_then(|v| v.parse::<f64>().ok())
    });
    text.lines()
        .filter_map(|line| {
            let cells: Vec<&str> = line
                .trim()
                .trim_matches('|')
                .split('|')
                .map(str::trim)
                .collect();
            let (a, b) = cells.first()?.split_once("<>")?;
            let start: f64 = a.trim().parse().ok()?;
            let end: f64 = match b.trim() {
                "Dur" => duration.unwrap_or(start),
                v => v.parse().ok()?,
            };
            Some(IoPoint {
                start,
                end,
                frames: cells.get(1)?.parse().ok()?,
                bytes: cells.get(2)?.parse().ok()?,
            })
        })
        .collect()
}

/// `-z plen,tree`: buckets `40-79` … `5120 and greater` with count, average and percent.
pub fn parse_plen(text: &str) -> Vec<LengthBucket> {
    text.lines()
        .filter(|l| l.starts_with(' '))
        .filter_map(|line| {
            let t = line.trim();
            let (label, rest) = if let Some(at) = t.find(" and greater") {
                (
                    &t[..at + " and greater".len()],
                    &t[at + " and greater".len()..],
                )
            } else {
                let at = t.find(char::is_whitespace)?;
                (&t[..at], &t[at..])
            };
            if !label.chars().next()?.is_ascii_digit() {
                return None;
            }
            let words: Vec<&str> = rest.split_whitespace().collect();
            let count: u64 = words.first()?.parse().ok()?;
            let percent = words
                .iter()
                .find_map(|w| w.strip_suffix('%'))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0.0);
            Some(LengthBucket {
                label: label.to_owned(),
                count,
                average: words.get(1).and_then(|v| v.parse().ok()),
                percent,
            })
        })
        .collect()
}

/// `-z follow,tcp,raw,N`: one chunk per line of hex, the server's lines start with a tab.
pub fn parse_follow_raw(
    text: &str,
    max_bytes: usize,
) -> (Option<String>, Option<String>, Vec<StreamChunk>, bool) {
    let mut client = None;
    let mut server = None;
    let mut chunks: Vec<StreamChunk> = Vec::new();
    let mut total = 0usize;
    let mut truncated = false;
    for line in text.lines() {
        if let Some(v) = line.strip_prefix("Node 0: ") {
            client = Some(clean_text(v.trim(), 128));
            continue;
        }
        if let Some(v) = line.strip_prefix("Node 1: ") {
            server = Some(clean_text(v.trim(), 128));
            continue;
        }
        let from_client = !line.starts_with('\t');
        let hex = line.trim();
        if hex.is_empty() || hex.len() % 2 != 0 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            continue;
        }
        let mut hex = hex.to_ascii_lowercase();
        if total + hex.len() / 2 > max_bytes {
            hex.truncate((max_bytes - total) * 2);
            truncated = true;
        }
        let length = hex.len() / 2;
        total += length;
        if length > 0 {
            // a direction keeps one chunk until the other speaks
            match chunks.last_mut() {
                Some(last) if last.from_client == from_client => {
                    last.hex.push_str(&hex);
                    last.length += length;
                }
                _ => chunks.push(StreamChunk {
                    from_client,
                    hex,
                    length,
                }),
            }
        }
        if truncated {
            break;
        }
    }
    (client, server, chunks, truncated)
}

const SEVERITIES: [(u32, &str); 5] = [
    (0x0010_0000, "comment"),
    (0x0020_0000, "chat"),
    (0x0040_0000, "note"),
    (0x0060_0000, "warning"),
    (0x0080_0000, "error"),
];

const GROUPS: [(u32, &str); 17] = [
    (0x0100_0000, "Checksum"),
    (0x0200_0000, "Sequence"),
    (0x0300_0000, "Response code"),
    (0x0400_0000, "Request code"),
    (0x0500_0000, "Undecoded"),
    (0x0600_0000, "Reassemble"),
    (0x0700_0000, "Malformed"),
    (0x0800_0000, "Debug"),
    (0x0900_0000, "Protocol"),
    (0x0a00_0000, "Security"),
    (0x0b00_0000, "Comment"),
    (0x0c00_0000, "Decryption"),
    (0x0d00_0000, "Assumption"),
    (0x0e00_0000, "Deprecated"),
    (0x0f00_0000, "Receive"),
    (0x1000_0000, "Interface"),
    (0x1100_0000, "Bluetooth"),
];

fn severity_name(value: &str) -> String {
    match value.trim().parse::<u32>() {
        Ok(n) => SEVERITIES
            .iter()
            .find(|(v, _)| *v == n)
            .map(|(_, s)| (*s).to_owned())
            .unwrap_or_else(|| "note".into()),
        Err(_) => value.trim().to_ascii_lowercase(),
    }
}

fn group_name(value: &str) -> String {
    match value.trim().parse::<u32>() {
        Ok(n) => GROUPS
            .iter()
            .find(|(v, _)| *v == n)
            .map(|(_, s)| (*s).to_owned())
            .unwrap_or_else(|| format!("0x{n:x}")),
        Err(_) => value.trim().to_owned(),
    }
}

/// Expert info from `-T fields -e frame.number -e _ws.expert.severity -e _ws.expert.group
/// -e <protocol> -e _ws.expert.message -E aggregator=|`, counted per kind with the first frame.
pub fn parse_expert(text: &str) -> Vec<ExpertEntry> {
    let mut map: BTreeMap<(String, String, String, String), ExpertEntry> = BTreeMap::new();
    for line in text.lines() {
        let f: Vec<&str> = line.split('\t').collect();
        if f.len() < 5 {
            continue;
        }
        let Ok(frame) = f[0].trim().parse::<u32>() else {
            continue;
        };
        let severities: Vec<&str> = f[1].split('|').collect();
        let groups: Vec<&str> = f[2].split('|').collect();
        let protocol = clean_text(f[3].trim(), 32);
        for (i, message) in f[4].split('|').enumerate() {
            let message = clean_text(message.trim(), 512);
            if message.is_empty() {
                continue;
            }
            let severity = severity_name(
                severities
                    .get(i)
                    .or(severities.first())
                    .copied()
                    .unwrap_or(""),
            );
            let group = group_name(groups.get(i).or(groups.first()).copied().unwrap_or(""));
            let key = (
                severity.clone(),
                group.clone(),
                protocol.clone(),
                message.clone(),
            );
            map.entry(key)
                .and_modify(|e| {
                    e.count += 1;
                    e.first_frame = e.first_frame.min(frame);
                })
                .or_insert(ExpertEntry {
                    severity,
                    group,
                    protocol: protocol.clone(),
                    summary: message,
                    count: 1,
                    first_frame: frame,
                });
        }
    }
    let rank = |s: &str| match s {
        "error" => 0,
        "warning" => 1,
        "note" => 2,
        "chat" => 3,
        _ => 4,
    };
    let mut out: Vec<ExpertEntry> = map.into_values().collect();
    out.sort_by(|a, b| {
        rank(&a.severity)
            .cmp(&rank(&b.severity))
            .then(b.count.cmp(&a.count))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIX: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/tshark/");

    fn fixture(name: &str) -> String {
        std::fs::read_to_string(format!("{FIX}{name}")).unwrap()
    }

    #[test]
    fn reads_interface_lists_of_macos_and_windows() {
        let mac = parse_interfaces(&fixture("interfaces-macos.txt"));
        assert_eq!(mac.len(), 12);
        assert_eq!(
            (mac[0].name.as_str(), mac[0].kind),
            ("en0", InterfaceKind::Wifi)
        );
        assert_eq!(mac[5].kind, InterfaceKind::Loopback);
        assert_eq!(mac[8].description.as_deref(), Some("USB 10/100/1000 LAN"));
        assert_eq!(mac[8].kind, InterfaceKind::Ethernet);
        assert_eq!(mac[9].kind, InterfaceKind::Extcap);
        let win = parse_interfaces(&fixture("interfaces-windows.txt"));
        assert_eq!(
            win[0].name,
            "\\Device\\NPF_{3B1F7C55-9E21-4E5C-9F9A-1D2E3F405060}"
        );
        assert_eq!(win[1].kind, InterfaceKind::Wifi);
        assert_eq!(win[2].kind, InterfaceKind::Loopback);
        assert_eq!(
            win[3].description.as_deref(),
            Some("Event Tracing for Windows (ETW) reader")
        );
        assert!(parse_interfaces("garbage\n\n").is_empty());
    }

    #[test]
    fn reads_packet_rows_of_ipv4_ipv6_arp_and_cleans_foreign_text() {
        let columns = PacketColumns {
            protocol: Some("_ws.col.protocol".into()),
            info: Some("_ws.col.info".into()),
        };
        let rows: Vec<PacketRow> = fixture("packets-fields.tsv")
            .lines()
            .filter_map(|l| parse_packet_line(l, &columns))
            .collect();
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0].source, "192.168.1.20");
        assert_eq!(rows[0].dst_port, Some(443));
        assert_eq!(rows[0].tcp_stream, Some(0));
        assert!(rows[0].info.contains("[SYN]"));
        assert_eq!(rows[1].source, "fe80::1");
        assert_eq!(rows[1].src_port, Some(5353));
        assert_eq!(rows[1].protocol, "MDNS");
        assert_eq!(rows[2].source, "192.168.1.20", "ARP sender address");
        assert_eq!(rows[2].src_port, None);
        assert!(!rows[3].info.contains('\u{7}'), "control characters go");
        assert!(
            rows[3].info.contains("<script>"),
            "kept as text, shown as text"
        );
        // without column fields: derived from the protocols and ports
        let derived = parse_packet_line(
            fixture("packets-fields.tsv").lines().next().unwrap(),
            &PacketColumns::default(),
        )
        .unwrap();
        assert_eq!(derived.protocol, "TCP");
        assert_eq!(derived.info, "52345 → 443");
        assert!(parse_packet_line("x\ty", &columns).is_none());
    }

    #[test]
    fn resolves_column_fields_of_the_installed_tshark() {
        let names: std::collections::HashSet<String> =
            parse_fields_catalog(&fixture("fields-catalog.txt"))
                .into_iter()
                .map(|f| f.name)
                .collect();
        let c = PacketColumns::from_catalog(&names);
        assert_eq!(c.info.as_deref(), Some("_ws.col.info"));
        let old: std::collections::HashSet<String> = ["_ws.col.Info".to_owned()].into();
        assert_eq!(
            PacketColumns::from_catalog(&old).info.as_deref(),
            Some("_ws.col.Info")
        );
        assert!(PacketColumns::default()
            .field_args()
            .contains(&"frame.protocols".to_owned()));
    }

    #[test]
    fn knows_capture_files_by_their_first_bytes() {
        assert!(is_capture_file(&[0x0a, 0x0d, 0x0d, 0x0a, 0, 0]));
        assert!(is_capture_file(&[0xd4, 0xc3, 0xb2, 0xa1]));
        assert!(is_capture_file(&[0x4d, 0x3c, 0xb2, 0xa1]));
        assert!(!is_capture_file(b"<html>"));
        assert!(!is_capture_file(&[0x0a]));
    }

    #[test]
    fn reads_dropped_packets() {
        assert_eq!(
            parse_dropped("1234 packets captured\n17 packets dropped\n"),
            Some(17)
        );
        assert_eq!(parse_dropped("5 packets captured"), None);
    }

    #[test]
    fn reads_the_protocol_tree_of_pdml() {
        let layers = parse_pdml(&fixture("packet-http.pdml"));
        let names: Vec<&str> = layers.iter().map(|l| l.name.as_str()).collect();
        assert_eq!(
            names,
            ["frame", "eth", "ip", "tcp", "http"],
            "geninfo is left out"
        );
        let eth = &layers[1];
        assert_eq!(eth.children.len(), 3);
        assert_eq!(
            eth.children[1].children.len(),
            0,
            "hidden fields are left out"
        );
        assert_eq!((eth.children[1].pos, eth.children[1].size), (6, 6));
        let http = &layers[4];
        assert_eq!(http.children[0].name, "");
        assert!(http.children[0].showname.starts_with("GET / HTTP/1.1"));
        assert_eq!(http.children[0].children[0].showname, "Request Method: GET");
        // a cut document keeps what was read
        let xml = fixture("packet-http.pdml");
        let cut = &xml[..xml.find("<field name=\"tcp.dstport\"").unwrap()];
        let partial = parse_pdml(cut);
        assert_eq!(partial.len(), 4);
        assert_eq!(
            partial[3].children.len(),
            1,
            "tcp with the fields read so far"
        );
        assert!(parse_pdml("not xml").is_empty());
    }

    #[test]
    fn limits_deep_pdml() {
        let mut xml = String::from("<pdml><packet>");
        for _ in 0..200 {
            xml.push_str("<field name=\"x\" pos=\"0\" size=\"1\">");
        }
        let layers = parse_pdml(&xml);
        fn depth(n: &ProtocolNode) -> usize {
            1 + n.children.iter().map(depth).max().unwrap_or(0)
        }
        assert_eq!(depth(&layers[0]), MAX_PDML_DEPTH);
    }

    #[test]
    fn reads_hex_dumps() {
        let (bytes, cut) = parse_hex_dump(&fixture("packet-http.hex"), 1 << 20);
        assert_eq!(bytes.len(), 70);
        assert_eq!(&bytes[54..57], b"GET");
        assert!(!cut);
        let (few, cut) = parse_hex_dump(&fixture("packet-http.hex"), 10);
        assert_eq!((few.len(), cut), (10, true));
        let two = "Frame (4 bytes):\n0000  01 02 03 04   ....\n\nReassembled TCP (2 bytes):\n0000  aa bb   ..\n";
        assert_eq!(parse_hex_dump(two, 100).0, [1, 2, 3, 4]);
    }

    #[test]
    fn reads_the_protocol_hierarchy() {
        let tree = parse_phs(&fixture("phs.txt"));
        assert_eq!(tree.len(), 1);
        let eth = &tree[0];
        assert_eq!((eth.frames, eth.percent), (100, 100.0));
        assert_eq!(
            eth.children
                .iter()
                .map(|c| c.protocol.as_str())
                .collect::<Vec<_>>(),
            ["ip", "arp"]
        );
        let tcp = &eth.children[0].children[0];
        assert_eq!(tcp.children.len(), 2);
        assert_eq!(tcp.percent, 70.0);
    }

    #[test]
    fn reads_endpoints_and_conversations_with_units() {
        let ep = parse_endpoints(&fixture("endpoints-tcp.txt"), true);
        assert_eq!(ep.len(), 2);
        assert_eq!(ep[0].port, Some(52345));
        assert_eq!(ep[0].bytes, 24_000);
        assert_eq!(ep[0].tx_bytes, 4120);
        let conv = parse_conversations(&fixture("conv-ip.txt"));
        assert_eq!(conv.len(), 2);
        assert_eq!(conv[0].a, "192.168.1.20");
        assert_eq!(conv[0].b, "93.184.216.34");
        assert_eq!(
            (conv[0].b_to_a_bytes, conv[0].a_to_b_bytes, conv[0].bytes),
            (19_000, 4120, 24_000)
        );
        assert_eq!(conv[1].duration, 0.0123);
    }

    #[test]
    fn reads_io_stat_and_packet_lengths() {
        let io = parse_io_stat(&fixture("io-stat.txt"));
        assert_eq!(io.len(), 4);
        assert_eq!(
            (io[0].start, io[0].end, io[0].frames, io[0].bytes),
            (0.0, 1.0, 60, 30000)
        );
        assert_eq!(io[3].end, 3.5, "the last row ends at the duration");
        let plen = parse_plen(&fixture("plen.txt"));
        assert_eq!(plen.len(), 10);
        assert_eq!(plen[2].label, "40-79");
        assert_eq!(
            (plen[2].count, plen[2].average, plen[2].percent),
            (50, Some(60.0), 50.0)
        );
        assert_eq!(plen[9].label, "5120 and greater");
        assert_eq!(plen[0].average, None);
    }

    #[test]
    fn reads_a_followed_stream() {
        let (client, server, chunks, cut) = parse_follow_raw(&fixture("follow-raw.txt"), 1 << 20);
        assert_eq!(client.as_deref(), Some("192.168.1.20:52345"));
        assert_eq!(server.as_deref(), Some("93.184.216.34:80"));
        assert_eq!(chunks.len(), 3, "server lines in a row are one chunk");
        assert!(chunks[0].from_client && !chunks[1].from_client && chunks[2].from_client);
        assert_eq!(chunks[1].length, 17 + 6);
        assert!(!cut);
        let (_, _, few, cut) = parse_follow_raw(&fixture("follow-raw.txt"), 20);
        assert!(cut);
        assert_eq!(few.iter().map(|c| c.length).sum::<usize>(), 20);
    }

    #[test]
    fn counts_expert_info_with_names_or_numbers() {
        let entries = parse_expert(&fixture("expert-fields.tsv"));
        let warnings: Vec<&ExpertEntry> =
            entries.iter().filter(|e| e.severity == "warning").collect();
        assert_eq!(warnings.len(), 2);
        let previous = warnings
            .iter()
            .find(|e| e.summary.starts_with("Previous"))
            .unwrap();
        assert_eq!((previous.count, previous.first_frame), (2, 5));
        let retrans = warnings
            .iter()
            .find(|e| e.summary.contains("retransmission"))
            .unwrap();
        assert_eq!(retrans.group, "Sequence");
        assert!(entries
            .iter()
            .any(|e| e.severity == "chat" && e.summary.contains("window 65535")));
        assert!(entries
            .iter()
            .any(|e| e.severity == "note" && e.summary.starts_with("Duplicate ACK")));
        assert_eq!(entries[0].severity, "warning");
    }
}
