//! Reverse lookups (PTR) as DNS messages: to the network's resolver over port 53, and to a device
//! itself over mDNS (port 5353, a one-shot "legacy unicast" query that Bonjour devices answer
//! directly). Building and reading the messages is pure.

use std::net::IpAddr;

const TYPE_PTR: u16 = 12;
const CLASS_IN: u16 = 1;
/// More labels than any real name has; a pointer loop ends here.
const MAX_JUMPS: usize = 32;

/// `4.178.168.192.in-addr.arpa`, or the nibbles of an IPv6 address under `ip6.arpa`.
pub fn reverse_name(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, d] = v4.octets();
            format!("{d}.{c}.{b}.{a}.in-addr.arpa")
        }
        IpAddr::V6(v6) => {
            let mut out = String::new();
            for byte in v6.octets().iter().rev() {
                out.push_str(&format!("{:x}.{:x}.", byte & 0x0f, byte >> 4));
            }
            out.push_str("ip6.arpa");
            out
        }
    }
}

/// A standard query for the PTR record of `name`, recursion desired.
pub fn ptr_query(id: u16, name: &str) -> Vec<u8> {
    let mut msg = Vec::with_capacity(64);
    msg.extend_from_slice(&id.to_be_bytes());
    msg.extend_from_slice(&[0x01, 0x00]); // RD
    msg.extend_from_slice(&[0, 1, 0, 0, 0, 0, 0, 0]); // one question
    for label in name.split('.').filter(|l| !l.is_empty()) {
        let bytes = &label.as_bytes()[..label.len().min(63)];
        msg.push(bytes.len() as u8);
        msg.extend_from_slice(bytes);
    }
    msg.push(0);
    msg.extend_from_slice(&TYPE_PTR.to_be_bytes());
    msg.extend_from_slice(&CLASS_IN.to_be_bytes());
    msg
}

fn u16_at(buf: &[u8], pos: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*buf.get(pos)?, *buf.get(pos + 1)?]))
}

/// The name at `pos` (labels and compression pointers) and the position after it.
fn read_name(buf: &[u8], mut pos: usize) -> Option<(String, usize)> {
    let mut labels: Vec<String> = Vec::new();
    let mut end = None;
    for _ in 0..MAX_JUMPS * 4 {
        let len = *buf.get(pos)?;
        if len == 0 {
            return Some((labels.join("."), end.unwrap_or(pos + 1)));
        }
        if len & 0xc0 == 0xc0 {
            let target = usize::from(u16_at(buf, pos)? & 0x3fff);
            end.get_or_insert(pos + 2);
            if target >= pos {
                return None; // pointers only point back
            }
            pos = target;
            continue;
        }
        let len = usize::from(len);
        let label = buf.get(pos + 1..pos + 1 + len)?;
        labels.push(
            String::from_utf8_lossy(label)
                .chars()
                .filter(|c| !c.is_control())
                .collect(),
        );
        pos += 1 + len;
    }
    None
}

fn skip_name(buf: &[u8], pos: usize) -> Option<usize> {
    read_name(buf, pos).map(|(_, next)| next)
}

/// The first PTR answer of a response, without the trailing dot. `id` is checked when given (mDNS
/// responders may answer with id 0).
pub fn parse_ptr_answer(buf: &[u8], id: Option<u16>) -> Option<String> {
    if buf.len() < 12 || buf[2] & 0x80 == 0 {
        return None; // not a response
    }
    if id.is_some_and(|id| u16_at(buf, 0) != Some(id)) {
        return None;
    }
    if buf[3] & 0x0f != 0 {
        return None; // NXDOMAIN and other errors
    }
    let questions = u16_at(buf, 4)?;
    let answers = u16_at(buf, 6)?;
    let mut pos = 12;
    for _ in 0..questions {
        pos = skip_name(buf, pos)? + 4;
    }
    for _ in 0..answers {
        pos = skip_name(buf, pos)?;
        let kind = u16_at(buf, pos)?;
        let length = usize::from(u16_at(buf, pos + 8)?);
        let data = pos + 10;
        if kind == TYPE_PTR {
            let (name, _) = read_name(buf, data)?;
            let name = name.trim_end_matches('.').to_owned();
            if !name.is_empty() {
                return Some(name);
            }
        }
        pos = data + length;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_reverse_names() {
        assert_eq!(
            reverse_name("192.168.178.4".parse().unwrap()),
            "4.178.168.192.in-addr.arpa"
        );
        let v6 = reverse_name("2001:db8::1".parse().unwrap());
        assert!(v6.starts_with("1.0.0.0.0.0.0.0"));
        assert!(v6.ends_with("8.b.d.0.1.0.0.2.ip6.arpa"));
    }

    /// A response as a FRITZ!Box sends it: the question, then the answer with a pointer to it.
    fn response(id: u16, rcode: u8, name: &str) -> Vec<u8> {
        let query = ptr_query(id, "4.178.168.192.in-addr.arpa");
        let mut msg = query.clone();
        msg[2] = 0x81;
        msg[3] = 0x80 | rcode;
        msg[7] = 1; // one answer
        msg.extend_from_slice(&[0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 60]);
        let mut rdata = Vec::new();
        for label in name.split('.') {
            rdata.push(label.len() as u8);
            rdata.extend_from_slice(label.as_bytes());
        }
        rdata.push(0);
        msg.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
        msg.extend_from_slice(&rdata);
        msg
    }

    #[test]
    fn reads_the_ptr_answer() {
        let msg = response(7, 0, "proxmox.fritz.box");
        assert_eq!(
            parse_ptr_answer(&msg, Some(7)).as_deref(),
            Some("proxmox.fritz.box")
        );
        assert_eq!(
            parse_ptr_answer(&msg, None).as_deref(),
            Some("proxmox.fritz.box")
        );
        assert_eq!(parse_ptr_answer(&msg, Some(8)), None);
        assert_eq!(parse_ptr_answer(&response(7, 3, "x"), Some(7)), None);
        // the query itself is no answer
        assert_eq!(parse_ptr_answer(&ptr_query(7, "a.b"), Some(7)), None);
    }

    #[test]
    fn survives_broken_messages() {
        let msg = response(7, 0, "proxmox.fritz.box");
        for cut in 0..msg.len() {
            let _ = parse_ptr_answer(&msg[..cut], Some(7));
        }
        // a pointer to itself
        let mut looped = msg.clone();
        let at = looped.len() - 19;
        looped[at] = 0xc0;
        looped[at + 1] = at as u8;
        let _ = parse_ptr_answer(&looped, Some(7));
    }
}
