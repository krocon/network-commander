//! Reads the output of iPerf3 while it runs: line-delimited JSON (`--json-stream`, iPerf3 ≥ 3.16)
//! or, for older versions, the text lines (`--forceflush -f k`). Free of Tauri. Both give the same
//! events: started, interval points, the end totals, an error.

use crate::models::iperf::{Direction, IntervalPoint, SpeedTestResults};
use serde_json::Value;

/// Totals iPerf3 reports at the end.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EndTotals {
    pub upload_bps: Option<f64>,
    pub download_bps: Option<f64>,
    pub jitter_ms: Option<f64>,
    pub lost_percent: Option<f64>,
    pub retransmits: Option<u64>,
    pub transfer_bytes: Option<u64>,
    pub duration_secs: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ParsedEvent {
    Started {
        version: Option<String>,
    },
    /// Points without their `seq` (the service numbers them).
    Intervals(Vec<IntervalPoint>),
    End(EndTotals),
    Error(String),
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn int(v: &Value, key: &str) -> Option<u64> {
    v.get(key).and_then(Value::as_u64)
}

fn point(sum: &Value) -> Option<IntervalPoint> {
    if sum.get("omitted").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let sender = sum.get("sender").and_then(Value::as_bool).unwrap_or(true);
    Some(IntervalPoint {
        seq: 0,
        start_sec: num(sum, "start")?,
        end_sec: num(sum, "end")?,
        direction: if sender {
            Direction::Upload
        } else {
            Direction::Download
        },
        bps: num(sum, "bits_per_second")?.max(0.0),
        bytes: int(sum, "bytes").unwrap_or(0),
        retransmits: int(sum, "retransmits"),
        jitter_ms: num(sum, "jitter_ms"),
        lost_packets: int(sum, "lost_packets"),
        total_packets: int(sum, "packets"),
    })
}

/// One line of `--json-stream`.
pub fn parse_stream_line(line: &str) -> Option<ParsedEvent> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    let data = value.get("data")?;
    match value.get("event")?.as_str()? {
        "start" => Some(ParsedEvent::Started {
            version: data
                .get("version")
                .and_then(Value::as_str)
                .map(|v| v.trim_start_matches("iperf ").to_owned()),
        }),
        "interval" => {
            let points: Vec<IntervalPoint> = ["sum", "sum_bidir_reverse"]
                .iter()
                .filter_map(|k| data.get(*k))
                .filter_map(point)
                .collect();
            Some(ParsedEvent::Intervals(points))
        }
        "end" => Some(ParsedEvent::End(end_totals(data))),
        "error" => Some(ParsedEvent::Error(
            data.as_str()
                .unwrap_or("iPerf3 meldet einen Fehler")
                .to_owned(),
        )),
        _ => None,
    }
}

/// The totals of an `end` object (also of `-J` output).
pub fn end_totals(data: &Value) -> EndTotals {
    let get = |k: &str| data.get(k).filter(|v| v.is_object());
    let forward_received = get("sum_received").or_else(|| get("sum"));
    let forward_sent = get("sum_sent").or_else(|| get("sum"));
    let reverse_received = get("sum_received_bidir_reverse");
    let reverse_sent = get("sum_sent_bidir_reverse");
    let mut t = EndTotals::default();
    let sender = forward_sent
        .and_then(|s| s.get("sender"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let forward_bps = forward_received.and_then(|s| num(s, "bits_per_second"));
    if sender {
        t.upload_bps = forward_bps;
    } else {
        t.download_bps = forward_bps;
    }
    if let Some(rev) = reverse_received {
        t.download_bps = num(rev, "bits_per_second");
    }
    let retransmits: Vec<u64> = [forward_sent, reverse_sent]
        .into_iter()
        .flatten()
        .filter_map(|s| int(s, "retransmits"))
        .collect();
    t.retransmits = (!retransmits.is_empty()).then(|| retransmits.iter().sum());
    let bytes: Vec<u64> = [forward_sent, reverse_sent]
        .into_iter()
        .flatten()
        .filter_map(|s| int(s, "bytes"))
        .collect();
    t.transfer_bytes = (!bytes.is_empty()).then(|| bytes.iter().sum());
    t.duration_secs = forward_sent.and_then(|s| num(s, "seconds"));
    // UDP: what the receiving side saw
    let udp = get("sum_received")
        .filter(|s| s.get("jitter_ms").is_some())
        .or_else(|| get("sum").filter(|s| s.get("jitter_ms").is_some()));
    if let Some(udp) = udp {
        t.jitter_ms = num(udp, "jitter_ms");
        t.lost_percent = num(udp, "lost_percent");
    }
    t
}

/// A size of the text output: `4.97 GBytes` (iPerf3 counts bytes in powers of 1024).
fn text_bytes(value: &str, unit: &str) -> Option<u64> {
    let n: f64 = value.parse().ok()?;
    let factor = match unit {
        "Bytes" => 1.0,
        "KBytes" => 1024.0,
        "MBytes" => 1024.0 * 1024.0,
        "GBytes" => 1024.0 * 1024.0 * 1024.0,
        "TBytes" => 1024.0_f64.powi(4),
        _ => return None,
    };
    Some((n * factor) as u64)
}

/// A rate of the text output: `941 Mbits/sec` (powers of 1000).
fn text_bps(value: &str, unit: &str) -> Option<f64> {
    let n: f64 = value.parse().ok()?;
    let factor = match unit {
        "bits/sec" => 1.0,
        "Kbits/sec" => 1e3,
        "Mbits/sec" => 1e6,
        "Gbits/sec" => 1e9,
        "Tbits/sec" => 1e12,
        _ => return None,
    };
    Some(n * factor)
}

#[derive(Debug, Clone, PartialEq)]
struct TextLine {
    sum: bool,
    tag: Option<Direction>,
    start: f64,
    end: f64,
    bytes: u64,
    bps: f64,
    retransmits: Option<u64>,
    jitter_ms: Option<f64>,
    lost: Option<u64>,
    total: Option<u64>,
    lost_percent: Option<f64>,
    /// `Some(true)` = sender total, `Some(false)` = receiver total, `None` = an interval.
    sender: Option<bool>,
}

fn parse_text(line: &str, udp: bool) -> Option<TextLine> {
    let line = line.trim_end();
    let mut rest = line.strip_prefix('[')?;
    let (id, after) = rest.split_once(']')?;
    rest = after;
    let mut tag = None;
    if let Some(after) = rest.strip_prefix('[') {
        let (t, after) = after.split_once(']')?;
        tag = match t.trim() {
            "TX-C" | "TX-S" => Some(Direction::Upload),
            "RX-C" | "RX-S" => Some(Direction::Download),
            _ => None,
        };
        rest = after;
    }
    let words: Vec<&str> = rest.split_whitespace().collect();
    if words.len() < 6 || words[1] != "sec" {
        return None;
    }
    let (a, b) = words[0].split_once('-')?;
    let bytes = text_bytes(words[2], words[3])?;
    let bps = text_bps(words[4], words[5])?;
    let mut extra: Vec<&str> = words[6..].to_vec();
    let sender = match extra.last() {
        Some(&"sender") => Some(true),
        Some(&"receiver") => Some(false),
        _ => None,
    };
    if sender.is_some() {
        extra.pop();
    }
    let mut out = TextLine {
        sum: id.trim() == "SUM",
        tag,
        start: a.parse().ok()?,
        end: b.parse().ok()?,
        bytes,
        bps,
        retransmits: None,
        jitter_ms: None,
        lost: None,
        total: None,
        lost_percent: None,
        sender,
    };
    if let Some(i) = extra.iter().position(|w| *w == "ms") {
        // UDP: `0.021 ms  1/181 (0.55%)`
        out.jitter_ms = extra.get(i.wrapping_sub(1)).and_then(|v| v.parse().ok());
        if let Some((lost, total)) = extra.get(i + 1).and_then(|v| v.split_once('/')) {
            out.lost = lost.parse().ok();
            out.total = total.parse().ok();
        }
        out.lost_percent = extra
            .get(i + 2)
            .map(|v| v.trim_matches(|c| c == '(' || c == ')' || c == '%'))
            .and_then(|v| v.parse().ok());
    } else if let Some(first) = extra.first() {
        // TCP: retransmits (then the congestion window); UDP client interval: datagrams
        let n: Option<u64> = first.parse().ok();
        if udp {
            out.total = n;
        } else {
            out.retransmits = n;
        }
    }
    Some(out)
}

/// Parses the text output line by line. `parallel`: with more than one stream only `[SUM]` lines
/// count; `reverse`: without a `[TX]`/`[RX]` tag the client receives.
#[derive(Debug, Default)]
pub struct TextParser {
    parallel: bool,
    reverse: bool,
    udp: bool,
    totals: Vec<TextLine>,
}

impl TextParser {
    pub fn new(parallel_streams: u16, reverse: bool, udp: bool) -> Self {
        Self {
            parallel: parallel_streams > 1,
            reverse,
            udp,
            totals: Vec::new(),
        }
    }

    pub fn feed(&mut self, line: &str) -> Option<ParsedEvent> {
        let trimmed = line.trim();
        if let Some(message) = trimmed.strip_prefix("iperf3: error - ") {
            return Some(ParsedEvent::Error(message.to_owned()));
        }
        if let Some(version) = trimmed
            .strip_prefix("iperf ")
            .filter(|_| trimmed.contains('('))
        {
            return Some(ParsedEvent::Started {
                version: version.split_whitespace().next().map(str::to_owned),
            });
        }
        let parsed = parse_text(line, self.udp)?;
        if self.parallel && !parsed.sum {
            return None;
        }
        if parsed.sender.is_some() {
            self.totals.push(parsed);
            return None;
        }
        let direction = parsed.tag.unwrap_or(if self.reverse {
            Direction::Download
        } else {
            Direction::Upload
        });
        Some(ParsedEvent::Intervals(vec![IntervalPoint {
            seq: 0,
            start_sec: parsed.start,
            end_sec: parsed.end,
            direction,
            bps: parsed.bps,
            bytes: parsed.bytes,
            retransmits: parsed.retransmits,
            jitter_ms: parsed.jitter_ms,
            lost_packets: parsed.lost,
            total_packets: parsed.total,
        }]))
    }

    /// The totals of the `sender`/`receiver` lines, once the output is complete.
    pub fn finish(&self) -> Option<EndTotals> {
        if self.totals.is_empty() {
            return None;
        }
        let mut t = EndTotals::default();
        let mut retransmits = Vec::new();
        let mut bytes = Vec::new();
        for line in &self.totals {
            let direction = line.tag.unwrap_or(if self.reverse {
                Direction::Download
            } else {
                Direction::Upload
            });
            match line.sender {
                Some(false) => {
                    match direction {
                        Direction::Upload => t.upload_bps = Some(line.bps),
                        Direction::Download => t.download_bps = Some(line.bps),
                    }
                    if line.jitter_ms.is_some() {
                        t.jitter_ms = line.jitter_ms;
                        t.lost_percent = line.lost_percent;
                    }
                }
                _ => {
                    if let Some(r) = line.retransmits {
                        retransmits.push(r);
                    }
                    bytes.push(line.bytes);
                    t.duration_secs = Some(line.end - line.start);
                }
            }
        }
        t.retransmits = (!retransmits.is_empty()).then(|| retransmits.iter().sum());
        t.transfer_bytes = (!bytes.is_empty()).then(|| bytes.iter().sum());
        Some(t)
    }
}

/// The results of a test from its points and, when there, the totals of iPerf3. Avg/Max/Min are
/// over the intervals, both directions added up per interval.
pub fn summarize(points: &[IntervalPoint], end: Option<&EndTotals>) -> SpeedTestResults {
    let mut per_seq: std::collections::BTreeMap<i64, f64> = Default::default();
    for p in points {
        // intervals of both directions share their start
        *per_seq
            .entry((p.start_sec * 1000.0).round() as i64)
            .or_default() += p.bps;
    }
    let totals: Vec<f64> = per_seq.into_values().collect();
    let mean_of = |dir: Direction| -> Option<f64> {
        let v: Vec<f64> = points
            .iter()
            .filter(|p| p.direction == dir)
            .map(|p| p.bps)
            .collect();
        (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64)
    };
    let jitter: Vec<f64> = points.iter().filter_map(|p| p.jitter_ms).collect();
    let lost: u64 = points.iter().filter_map(|p| p.lost_packets).sum();
    let packets: u64 = points
        .iter()
        .filter(|p| p.lost_packets.is_some())
        .filter_map(|p| p.total_packets)
        .sum();
    let retrans: Vec<u64> = points.iter().filter_map(|p| p.retransmits).collect();
    let mut r = SpeedTestResults {
        download_bps: end
            .and_then(|e| e.download_bps)
            .or_else(|| mean_of(Direction::Download)),
        upload_bps: end
            .and_then(|e| e.upload_bps)
            .or_else(|| mean_of(Direction::Upload)),
        avg_bps: (!totals.is_empty()).then(|| totals.iter().sum::<f64>() / totals.len() as f64),
        max_bps: totals.iter().cloned().reduce(f64::max),
        min_bps: totals.iter().cloned().reduce(f64::min),
        jitter_ms: end
            .and_then(|e| e.jitter_ms)
            .or_else(|| jitter.last().copied()),
        packet_loss_pct: end
            .and_then(|e| e.lost_percent)
            .or_else(|| (packets > 0).then(|| lost as f64 / packets as f64 * 100.0)),
        retransmits: end
            .and_then(|e| e.retransmits)
            .or_else(|| (!retrans.is_empty()).then(|| retrans.iter().sum())),
        transfer_bytes: end
            .and_then(|e| e.transfer_bytes)
            .or_else(|| (!points.is_empty()).then(|| points.iter().map(|p| p.bytes).sum())),
        duration_secs: end
            .and_then(|e| e.duration_secs)
            .or_else(|| points.iter().map(|p| p.end_sec).reduce(f64::max)),
    };
    if r.download_bps.is_none() && r.upload_bps.is_none() {
        r.avg_bps = None;
    }
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stream(
        text: &str,
    ) -> (
        Vec<IntervalPoint>,
        Option<EndTotals>,
        Option<String>,
        Option<String>,
    ) {
        let mut points = Vec::new();
        let mut end = None;
        let mut error = None;
        let mut version = None;
        for line in text.lines() {
            match parse_stream_line(line) {
                Some(ParsedEvent::Intervals(p)) => points.extend(p),
                Some(ParsedEvent::End(e)) => end = Some(e),
                Some(ParsedEvent::Error(e)) => error = Some(e),
                Some(ParsedEvent::Started { version: v }) => version = v,
                None => {}
            }
        }
        (points, end, error, version)
    }

    fn text(
        text: &str,
        parallel: u16,
        reverse: bool,
        udp: bool,
    ) -> (Vec<IntervalPoint>, Option<EndTotals>) {
        let mut parser = TextParser::new(parallel, reverse, udp);
        let mut points = Vec::new();
        for line in text.lines() {
            if let Some(ParsedEvent::Intervals(p)) = parser.feed(line) {
                points.extend(p);
            }
        }
        (points, parser.finish())
    }

    #[test]
    fn json_stream_tcp_upload() {
        let (points, end, error, version) =
            stream(include_str!("../../tests/fixtures/iperf3/tcp-stream.jsonl"));
        assert_eq!(version.as_deref(), Some("3.19"));
        assert!(error.is_none());
        assert_eq!(points.len(), 3);
        assert!(points.iter().all(|p| p.direction == Direction::Upload));
        assert_eq!(points[1].retransmits, Some(2));
        let end = end.unwrap();
        assert_eq!(end.upload_bps, Some(40809615463.2));
        assert_eq!(end.retransmits, Some(3));
        assert_eq!(end.transfer_bytes, Some(15309537280));
        let r = summarize(&points, Some(&end));
        assert_eq!(r.max_bps, Some(41743359217.8));
        assert_eq!(r.min_bps, Some(39920807364.5));
        assert!(r.jitter_ms.is_none());
        assert!(r.download_bps.is_none());
    }

    #[test]
    fn json_stream_udp_reverse_has_jitter_and_loss() {
        let (points, end, _, _) = stream(include_str!(
            "../../tests/fixtures/iperf3/udp-reverse-stream.jsonl"
        ));
        assert!(points.iter().all(|p| p.direction == Direction::Download));
        assert_eq!(points[1].lost_packets, Some(4));
        let end = end.unwrap();
        assert_eq!(end.download_bps, Some(9990134.6));
        assert_eq!(end.jitter_ms, Some(0.031));
        assert_eq!(end.lost_percent, Some(0.23324));
        assert!(end.upload_bps.is_none());
    }

    #[test]
    fn json_stream_bidir_keeps_both_directions_apart() {
        let (points, end, _, _) = stream(include_str!(
            "../../tests/fixtures/iperf3/bidir-stream.jsonl"
        ));
        assert_eq!(points.len(), 4);
        assert_eq!(
            points
                .iter()
                .filter(|p| p.direction == Direction::Download)
                .count(),
            2
        );
        let end = end.unwrap();
        assert_eq!(end.upload_bps, Some(18480000000.0));
        assert_eq!(end.download_bps, Some(16480000000.0));
        assert_eq!(end.retransmits, Some(6));
        let r = summarize(&points, Some(&end));
        assert_eq!(r.max_bps, Some(35000000000.0));
        assert_eq!(r.min_bps, Some(35000000000.0));
    }

    #[test]
    fn json_stream_error() {
        let (_, _, error, _) = stream(include_str!(
            "../../tests/fixtures/iperf3/error-stream.jsonl"
        ));
        assert!(error.unwrap().contains("unable to connect"));
        assert_eq!(parse_stream_line("not json"), None);
        assert_eq!(parse_stream_line("{\"event\":\"x\",\"data\":1}"), None);
    }

    #[test]
    fn text_tcp_upload() {
        let (points, end) = text(
            include_str!("../../tests/fixtures/iperf3/tcp-text.txt"),
            1,
            false,
            false,
        );
        assert_eq!(points.len(), 2);
        assert_eq!(points[0].bps, 42688342e3);
        assert_eq!(points[1].retransmits, Some(2));
        assert_eq!(points[0].bytes, (4.97 * 1024.0 * 1024.0 * 1024.0) as u64);
        let end = end.unwrap();
        assert_eq!(end.upload_bps, Some(43050000e3));
        assert_eq!(end.retransmits, Some(2));
        assert_eq!(end.duration_secs, Some(2.0));
    }

    #[test]
    fn text_udp_reads_datagrams_jitter_and_loss() {
        let (points, end) = text(
            include_str!("../../tests/fixtures/iperf3/udp-text.txt"),
            1,
            false,
            true,
        );
        assert_eq!(points[0].total_packets, Some(91));
        assert_eq!(points[0].retransmits, None);
        let end = end.unwrap();
        assert_eq!(end.jitter_ms, Some(0.021));
        assert_eq!(end.lost_percent, Some(0.55));
        assert_eq!(end.upload_bps, Some(1048e3));
    }

    #[test]
    fn text_bidir_parallel_uses_sum_lines() {
        let (points, end) = text(
            include_str!("../../tests/fixtures/iperf3/bidir-parallel-text.txt"),
            2,
            false,
            false,
        );
        assert_eq!(points.len(), 2);
        assert_eq!(points[0].direction, Direction::Upload);
        assert_eq!(points[1].direction, Direction::Download);
        let end = end.unwrap();
        assert_eq!(end.upload_bps, Some(17950000e3));
        assert_eq!(end.download_bps, Some(16990000e3));
        assert_eq!(end.retransmits, Some(7));
    }

    #[test]
    fn text_errors_and_reverse() {
        let mut parser = TextParser::new(1, true, false);
        assert_eq!(
            parser.feed("iperf3: error - unable to connect to server: Connection refused"),
            Some(ParsedEvent::Error(
                "unable to connect to server: Connection refused".into()
            ))
        );
        match parser.feed("[  5]   0.00-1.00   sec   112 MBytes   941 Mbits/sec") {
            Some(ParsedEvent::Intervals(p)) => assert_eq!(p[0].direction, Direction::Download),
            other => panic!("{other:?}"),
        }
        assert_eq!(parser.feed("Connecting to host 127.0.0.1, port 5201"), None);
        assert_eq!(
            parser.feed("[ ID] Interval           Transfer     Bitrate"),
            None
        );
    }

    #[test]
    fn nothing_measured_means_no_figures() {
        let r = summarize(&[], None);
        assert_eq!(r, SpeedTestResults::default());
    }
}
