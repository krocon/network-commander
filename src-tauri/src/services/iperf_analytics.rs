//! Evaluation of stored speed tests, free of Tauri: test A against test B, statistics per location
//! and the performance over time.

use crate::models::iperf::{
    LocationStats, MetricDelta, PerformancePoint, SpeedTestComparison, SpeedTestDetail,
    SpeedTestFilter, SpeedTestSummary, Stats,
};
use crate::services::iperf_service::effective_protocol;
use std::collections::BTreeMap;

fn delta(metric: &str, a: Option<f64>, b: Option<f64>) -> MetricDelta {
    let d = match (a, b) {
        (Some(a), Some(b)) => Some(b - a),
        _ => None,
    };
    let pct = match (a, d) {
        (Some(a), Some(d)) if a.abs() > f64::EPSILON => Some(d / a * 100.0),
        _ => None,
    };
    MetricDelta {
        metric: metric.into(),
        a,
        b,
        delta: d,
        delta_pct: pct,
    }
}

pub fn compare(a: SpeedTestDetail, b: SpeedTestDetail) -> SpeedTestComparison {
    let (ra, rb) = (&a.summary.results, &b.summary.results);
    let deltas = vec![
        delta("downloadBps", ra.download_bps, rb.download_bps),
        delta("uploadBps", ra.upload_bps, rb.upload_bps),
        delta("avgBps", ra.avg_bps, rb.avg_bps),
        delta("maxBps", ra.max_bps, rb.max_bps),
        delta("minBps", ra.min_bps, rb.min_bps),
        delta("jitterMs", ra.jitter_ms, rb.jitter_ms),
        delta("packetLossPct", ra.packet_loss_pct, rb.packet_loss_pct),
        delta(
            "retransmits",
            ra.retransmits.map(|v| v as f64),
            rb.retransmits.map(|v| v as f64),
        ),
    ];
    SpeedTestComparison { a, b, deltas }
}

/// Count, mean, median, min and max of the values there are.
pub fn stats(values: impl IntoIterator<Item = Option<f64>>) -> Stats {
    let mut v: Vec<f64> = values
        .into_iter()
        .flatten()
        .filter(|x| x.is_finite())
        .collect();
    if v.is_empty() {
        return Stats::default();
    }
    v.sort_by(|a, b| a.total_cmp(b));
    let n = v.len();
    let median = if n % 2 == 1 {
        v[n / 2]
    } else {
        (v[n / 2 - 1] + v[n / 2]) / 2.0
    };
    Stats {
        count: n as u32,
        mean: Some(v.iter().sum::<f64>() / n as f64),
        median: Some(median),
        min: v.first().copied(),
        max: v.last().copied(),
    }
}

/// A location as it is grouped: trimmed, empty = none.
pub fn location_key(location: Option<&str>) -> Option<String> {
    location
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
}

pub fn matches(test: &SpeedTestSummary, filter: &SpeedTestFilter) -> bool {
    let location_ok = match &filter.location {
        None => true,
        Some(l) if l.trim().is_empty() => location_key(test.location.as_deref()).is_none(),
        Some(l) => location_key(test.location.as_deref()).as_deref() == Some(l.trim()),
    };
    location_ok
        && filter
            .server
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .is_none_or(|s| test.config.server_address.trim() == s)
        && filter
            .protocol
            .is_none_or(|p| effective_protocol(&test.config) == p)
        && filter.from_ms.is_none_or(|f| test.started_at >= f)
        && filter.to_ms.is_none_or(|t| test.started_at <= t)
}

pub fn location_stats(tests: &[SpeedTestSummary], filter: &SpeedTestFilter) -> Vec<LocationStats> {
    let mut groups: BTreeMap<Option<String>, Vec<&SpeedTestSummary>> = BTreeMap::new();
    for t in tests.iter().filter(|t| matches(t, filter)) {
        groups
            .entry(location_key(t.location.as_deref()))
            .or_default()
            .push(t);
    }
    groups
        .into_iter()
        .map(|(location, runs)| LocationStats {
            location,
            runs: runs.len() as u32,
            download_bps: stats(runs.iter().map(|t| t.results.download_bps)),
            upload_bps: stats(runs.iter().map(|t| t.results.upload_bps)),
            jitter_ms: stats(runs.iter().map(|t| t.results.jitter_ms)),
            packet_loss_pct: stats(runs.iter().map(|t| t.results.packet_loss_pct)),
        })
        .collect()
}

pub fn history(tests: &[SpeedTestSummary], filter: &SpeedTestFilter) -> Vec<PerformancePoint> {
    let mut points: Vec<PerformancePoint> = tests
        .iter()
        .filter(|t| matches(t, filter))
        .map(|t| PerformancePoint {
            test_id: t.id,
            at: t.started_at,
            location: location_key(t.location.as_deref()),
            server: t.config.server_address.clone(),
            protocol: effective_protocol(&t.config),
            download_bps: t.results.download_bps,
            upload_bps: t.results.upload_bps,
            jitter_ms: t.results.jitter_ms,
            packet_loss_pct: t.results.packet_loss_pct,
        })
        .collect();
    points.sort_by_key(|p| (p.at, p.test_id));
    points
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::iperf::{Protocol, SpeedTestMode, SpeedTestResults, SpeedTestStatus};
    use crate::services::iperf_service::tests::config;

    fn test(
        id: i64,
        at: i64,
        location: Option<&str>,
        down: Option<f64>,
        mode: SpeedTestMode,
    ) -> SpeedTestSummary {
        SpeedTestSummary {
            id,
            label: format!("t{id}"),
            location: location.map(Into::into),
            config: config(mode),
            status: SpeedTestStatus::Finished,
            started_at: at,
            finished_at: Some(at + 1),
            results: SpeedTestResults {
                download_bps: down,
                upload_bps: Some(10.0),
                jitter_ms: (mode == SpeedTestMode::UdpClient).then_some(0.5),
                ..Default::default()
            },
            error: None,
            process_id: None,
            iperf_version: None,
            schedule_id: None,
            series_run_id: None,
            project_id: None,
        }
    }

    #[test]
    fn deltas_survive_zero_and_missing_values() {
        let d = delta("x", Some(100.0), Some(150.0));
        assert_eq!((d.delta, d.delta_pct), (Some(50.0), Some(50.0)));
        let zero = delta("x", Some(0.0), Some(5.0));
        assert_eq!((zero.delta, zero.delta_pct), (Some(5.0), None));
        let missing = delta("x", None, Some(5.0));
        assert_eq!((missing.delta, missing.delta_pct), (None, None));
        let a = SpeedTestDetail {
            summary: test(1, 0, None, Some(100.0), SpeedTestMode::TcpClient),
            intervals: vec![],
        };
        let b = SpeedTestDetail {
            summary: test(2, 0, None, Some(80.0), SpeedTestMode::TcpClient),
            intervals: vec![],
        };
        let c = compare(a, b);
        assert_eq!(c.deltas[0].delta_pct, Some(-20.0));
        assert_eq!(c.deltas.len(), 8);
    }

    #[test]
    fn statistics_with_median_of_even_and_odd_counts() {
        let s = stats([Some(1.0), Some(9.0), None, Some(5.0)]);
        assert_eq!(
            (s.count, s.median, s.min, s.max),
            (3, Some(5.0), Some(1.0), Some(9.0))
        );
        assert_eq!(stats([Some(1.0), Some(3.0)]).median, Some(2.0));
        assert_eq!(stats([None, Some(f64::NAN)]), Stats::default());
    }

    #[test]
    fn groups_by_location_with_blank_ones_together() {
        let tests = vec![
            test(1, 10, Some("Büro"), Some(100.0), SpeedTestMode::TcpClient),
            test(2, 20, Some(" Büro "), Some(200.0), SpeedTestMode::TcpClient),
            test(3, 30, Some("  "), Some(50.0), SpeedTestMode::TcpClient),
            test(4, 40, None, None, SpeedTestMode::TcpClient),
        ];
        let stats = location_stats(&tests, &SpeedTestFilter::default());
        assert_eq!(stats.len(), 2);
        assert_eq!(stats[0].location, None);
        assert_eq!(stats[0].runs, 2);
        assert_eq!(stats[0].download_bps.count, 1);
        assert_eq!(stats[1].location.as_deref(), Some("Büro"));
        assert_eq!(stats[1].download_bps.mean, Some(150.0));
    }

    #[test]
    fn history_filters_by_time_protocol_and_location() {
        let tests = vec![
            test(2, 20, Some("A"), Some(1.0), SpeedTestMode::UdpClient),
            test(1, 10, Some("A"), Some(2.0), SpeedTestMode::TcpClient),
            test(3, 30, Some("B"), Some(3.0), SpeedTestMode::TcpClient),
        ];
        let all = history(&tests, &SpeedTestFilter::default());
        assert_eq!(all.iter().map(|p| p.test_id).collect::<Vec<_>>(), [1, 2, 3]);
        let tcp_a = history(
            &tests,
            &SpeedTestFilter {
                location: Some("A".into()),
                protocol: Some(Protocol::Tcp),
                ..Default::default()
            },
        );
        assert_eq!(tcp_a.iter().map(|p| p.test_id).collect::<Vec<_>>(), [1]);
        let late = history(
            &tests,
            &SpeedTestFilter {
                from_ms: Some(15),
                to_ms: Some(25),
                ..Default::default()
            },
        );
        assert_eq!(late.iter().map(|p| p.test_id).collect::<Vec<_>>(), [2]);
    }
}
