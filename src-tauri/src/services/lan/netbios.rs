//! NetBIOS node status (UDP 137): the name and workgroup of Windows computers, NAS and Samba
//! servers. Building the request and reading the answer is pure.

/// What a node status answer tells.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetbiosInfo {
    pub name: String,
    pub group: Option<String>,
}

/// A node status request (`NBSTAT`) for the wildcard name `*`.
pub fn status_request(id: u16) -> Vec<u8> {
    let mut msg = Vec::with_capacity(50);
    msg.extend_from_slice(&id.to_be_bytes());
    msg.extend_from_slice(&[0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    // the name "*" padded with zeros to 16 bytes, first-level encoded: each nibble + 'A'
    msg.push(32);
    let mut name = [0u8; 16];
    name[0] = b'*';
    for byte in name {
        msg.push(b'A' + (byte >> 4));
        msg.push(b'A' + (byte & 0x0f));
    }
    msg.push(0);
    msg.extend_from_slice(&[0, 0x21, 0, 1]); // NBSTAT, IN
    msg
}

fn clean(raw: &[u8]) -> String {
    raw.iter()
        .map(|&b| char::from(b))
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_owned()
}

/// The workstation name (suffix 0x00, unique) and the group (suffix 0x00, group) of a node status
/// answer.
pub fn parse_status(buf: &[u8], id: u16) -> Option<NetbiosInfo> {
    if buf.len() < 12 || buf[..2] != id.to_be_bytes() || buf[2] & 0x80 == 0 {
        return None;
    }
    // the answer name: a pointer or the 34-byte encoded name
    let mut pos = 12;
    match *buf.get(pos)? {
        0xc0.. => pos += 2,
        len => pos += 1 + usize::from(len) + 1,
    }
    if buf.get(pos..pos + 2)? != [0, 0x21] {
        return None;
    }
    pos += 10; // type, class, ttl, length
    let count = usize::from(*buf.get(pos)?);
    pos += 1;
    let mut name = None;
    let mut group = None;
    for _ in 0..count {
        let entry = buf.get(pos..pos + 18)?;
        pos += 18;
        let (suffix, flags) = (entry[15], entry[16]);
        if suffix != 0 {
            continue;
        }
        let text = clean(&entry[..15]);
        if text.is_empty() {
            continue;
        }
        if flags & 0x80 != 0 {
            group.get_or_insert(text);
        } else {
            name.get_or_insert(text);
        }
    }
    name.map(|name| NetbiosInfo { name, group })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_the_wildcard_name() {
        let msg = status_request(0x0102);
        assert_eq!(&msg[..2], &[1, 2]);
        assert_eq!(msg[12], 32);
        assert_eq!(&msg[13..15], b"CK");
        assert_eq!(&msg[15..17], b"AA");
        assert_eq!(msg.len(), 12 + 34 + 4);
        assert_eq!(&msg[msg.len() - 4..], &[0, 0x21, 0, 1]);
    }

    fn entry(name: &str, suffix: u8, group: bool) -> Vec<u8> {
        let mut out = format!("{name:<15}").into_bytes();
        out.push(suffix);
        out.extend_from_slice(&[if group { 0x84 } else { 0x04 }, 0]);
        out
    }

    fn answer(id: u16, entries: &[Vec<u8>]) -> Vec<u8> {
        let request = status_request(id);
        let mut msg = request[..12].to_vec();
        msg[2] = 0x84;
        msg[5] = 0;
        msg[7] = 1;
        msg.extend_from_slice(&request[12..46]);
        msg.extend_from_slice(&[0, 0x21, 0, 1, 0, 0, 0, 0]);
        let data: Vec<u8> = std::iter::once(entries.len() as u8)
            .chain(entries.iter().flatten().copied())
            .chain([0u8; 6])
            .collect();
        msg.extend_from_slice(&(data.len() as u16).to_be_bytes());
        msg.extend_from_slice(&data);
        msg
    }

    #[test]
    fn reads_name_and_workgroup() {
        let msg = answer(
            9,
            &[
                entry("NAS", 0x20, false),
                entry("WORKGROUP", 0x00, true),
                entry("NAS", 0x00, false),
                entry("__MSBROWSE__", 0x01, true),
            ],
        );
        assert_eq!(
            parse_status(&msg, 9),
            Some(NetbiosInfo {
                name: "NAS".into(),
                group: Some("WORKGROUP".into())
            })
        );
        assert_eq!(parse_status(&msg, 8), None);
        for cut in 0..msg.len() {
            let _ = parse_status(&msg[..cut], 9);
        }
    }
}
