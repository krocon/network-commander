//! Export of reports (prompt 012): CSV (RFC 4180), JSON, XML (quick-xml), PDF (krilla, offline,
//! embedded Ubuntu font) and PCAPNG (copy of the capture file). Files are written next to the
//! target and renamed at the end, so a failed export leaves no half file; the target never is the
//! database or a capture file.

use crate::error::{AppError, AppResult, ErrorCode};
use crate::models::reports::ChartImage;
use crate::services::reports_service::{chrono_like, ReportData, ReportSection};
use base64::Engine;
use krilla::color::rgb;
use krilla::geom::{PathBuilder, Point, Rect, Size, Transform};
use krilla::image::Image;
use krilla::metadata::Metadata;
use krilla::num::NormalizedF32;
use krilla::page::PageSettings;
use krilla::paint::{Fill, Stroke};
use krilla::text::{Font, TextDirection};
use krilla::Document;
use quick_xml::events::{BytesDecl, BytesEnd, BytesStart, BytesText, Event};
use quick_xml::Writer;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const FORMATS: [&str; 5] = ["pdf", "csv", "json", "xml", "pcapng"];
const MAX_CHARTS: usize = 10;
const MAX_CHART_BYTES: usize = 6 * 1024 * 1024;

// ---------------------------------------------------------------- CSV

/// One CSV field (RFC 4180). Text from devices (banners, host names) that starts like a formula
/// gets a leading `'`, so a spreadsheet shows it instead of computing it; plain numbers stay.
pub fn csv_field(v: &str) -> String {
    let numeric = v.parse::<f64>().is_ok();
    let guarded = if !numeric && v.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{v}")
    } else {
        v.to_owned()
    };
    if guarded.contains([',', '"', '\n', '\r', ';']) {
        format!("\"{}\"", guarded.replace('"', "\"\""))
    } else {
        guarded
    }
}

fn csv_line(fields: impl IntoIterator<Item = String>) -> String {
    let mut line = fields
        .into_iter()
        .map(|f| csv_field(&f))
        .collect::<Vec<_>>()
        .join(",");
    line.push_str("\r\n");
    line
}

/// One table per section; several sections are separated by an empty line and start with their
/// title. UTF-8 with BOM, so spreadsheets detect the encoding.
pub fn to_csv(data: &ReportData) -> String {
    let mut out = String::from("\u{feff}");
    let single = data.sections.len() == 1;
    for (i, s) in data.sections.iter().enumerate() {
        if i > 0 {
            out.push_str("\r\n");
        }
        if !single {
            out.push_str(&csv_line([s.title.clone()]));
        }
        out.push_str(&csv_line(s.columns.clone()));
        for r in &s.rows {
            out.push_str(&csv_line(r.clone()));
        }
    }
    if data.sections.is_empty() {
        out.push_str(&csv_line(["Kennzahl".to_owned(), "Wert".to_owned()]));
        for (k, v) in &data.kpis {
            out.push_str(&csv_line([k.clone(), v.clone()]));
        }
    }
    out
}

// ---------------------------------------------------------------- JSON

pub fn to_json(data: &ReportData, charts: &[String]) -> AppResult<String> {
    let doc = serde_json::json!({
        "format": "network-commander-report",
        "schemaVersion": data.schema_version,
        "exportedAt": chrono_like(crate::models::now_ms()),
        "generator": format!("Network Commander {}", data.app_version),
        "charts": charts,
        "report": data,
    });
    serde_json::to_string_pretty(&doc)
        .map_err(|e| AppError::new(ErrorCode::ExportFailed, e.to_string()))
}

// ---------------------------------------------------------------- XML

/// Characters XML 1.0 cannot carry at all (control characters) are dropped; the writer escapes
/// `< > & " '`.
pub fn xml_text(v: &str) -> String {
    v.chars()
        .filter(|c| {
            matches!(c, '\t' | '\n' | '\r') || (*c >= ' ' && *c != '\u{fffe}' && *c != '\u{ffff}')
        })
        .collect()
}

fn xml_err(e: impl std::fmt::Display) -> AppError {
    AppError::new(ErrorCode::ExportFailed, format!("XML: {e}"))
}

pub fn to_xml(data: &ReportData) -> AppResult<String> {
    let mut w = Writer::new_with_indent(Vec::new(), b' ', 2);
    w.write_event(Event::Decl(BytesDecl::new("1.0", Some("UTF-8"), None)))
        .map_err(xml_err)?;
    let mut root = BytesStart::new("report");
    let version = data.schema_version.to_string();
    let created = chrono_like(data.created_at);
    let from = data.from_ms.map(chrono_like).unwrap_or_default();
    let to = data.to_ms.map(chrono_like).unwrap_or_default();
    let title = xml_text(&data.title);
    let project = xml_text(&data.project);
    for (k, v) in [
        ("schemaVersion", version.as_str()),
        ("title", title.as_str()),
        ("project", project.as_str()),
        ("from", from.as_str()),
        ("to", to.as_str()),
        ("createdAt", created.as_str()),
        ("appVersion", data.app_version.as_str()),
    ] {
        root.push_attribute((k, v));
    }
    w.write_event(Event::Start(root)).map_err(xml_err)?;
    let text = |w: &mut Writer<Vec<u8>>, name: &str, attrs: &[(&str, &str)], body: &str| {
        let mut start = BytesStart::new(name);
        for (k, v) in attrs {
            start.push_attribute((*k, xml_text(v).as_str()));
        }
        w.write_event(Event::Start(start))?;
        w.write_event(Event::Text(BytesText::new(&xml_text(body))))?;
        w.write_event(Event::End(BytesEnd::new(name)))
    };
    w.write_event(Event::Start(BytesStart::new("summary")))
        .map_err(xml_err)?;
    for p in &data.summary {
        text(&mut w, "p", &[], p).map_err(xml_err)?;
    }
    w.write_event(Event::End(BytesEnd::new("summary")))
        .map_err(xml_err)?;
    w.write_event(Event::Start(BytesStart::new("kpis")))
        .map_err(xml_err)?;
    for (k, v) in &data.kpis {
        text(&mut w, "kpi", &[("name", k)], v).map_err(xml_err)?;
    }
    w.write_event(Event::End(BytesEnd::new("kpis")))
        .map_err(xml_err)?;
    for s in &data.sections {
        let mut start = BytesStart::new("section");
        start.push_attribute(("key", xml_text(&s.key).as_str()));
        start.push_attribute(("title", xml_text(&s.title).as_str()));
        w.write_event(Event::Start(start)).map_err(xml_err)?;
        if let Some(n) = &s.note {
            text(&mut w, "note", &[], n).map_err(xml_err)?;
        }
        for r in &s.rows {
            w.write_event(Event::Start(BytesStart::new("row")))
                .map_err(xml_err)?;
            for (i, cell) in r.iter().enumerate() {
                let col = s.columns.get(i).map(String::as_str).unwrap_or("");
                text(&mut w, "cell", &[("column", col)], cell).map_err(xml_err)?;
            }
            w.write_event(Event::End(BytesEnd::new("row")))
                .map_err(xml_err)?;
        }
        w.write_event(Event::End(BytesEnd::new("section")))
            .map_err(xml_err)?;
    }
    w.write_event(Event::End(BytesEnd::new("report")))
        .map_err(xml_err)?;
    String::from_utf8(w.into_inner()).map_err(xml_err)
}

// ---------------------------------------------------------------- PDF

/// Paper colours: the PDF is always light, whatever scheme the app shows.
mod paper {
    pub const TEXT: (u8, u8, u8) = (0x1f, 0x24, 0x2b);
    pub const DIM: (u8, u8, u8) = (0x5b, 0x64, 0x70);
    pub const ACCENT: (u8, u8, u8) = (0x1f, 0x5f, 0xae);
    pub const RULE: (u8, u8, u8) = (0xc9, 0xcf, 0xd6);
    pub const STRIPE: (u8, u8, u8) = (0xf1, 0xf3, 0xf6);
    pub const HEAD: (u8, u8, u8) = (0xe3, 0xe8, 0xef);
}

const PAGE_W: f32 = 595.0;
const PAGE_H: f32 = 842.0;
const MARGIN: f32 = 48.0;
const CONTENT_W: f32 = PAGE_W - 2.0 * MARGIN;
const TOP: f32 = 64.0;
const BOTTOM: f32 = PAGE_H - 52.0;

/// Text widths from the font's advances (no shaping needed for Latin text).
struct Metrics {
    face: ttf_parser::Face<'static>,
    upem: f32,
}

impl Metrics {
    fn new(data: &'static [u8]) -> AppResult<Self> {
        let face = ttf_parser::Face::parse(data, 0)
            .map_err(|e| AppError::new(ErrorCode::ExportFailed, format!("Schrift: {e}")))?;
        let upem = face.units_per_em() as f32;
        Ok(Self { face, upem })
    }

    fn width(&self, text: &str, size: f32) -> f32 {
        let fallback = self
            .face
            .glyph_index(' ')
            .and_then(|g| self.face.glyph_hor_advance(g))
            .unwrap_or(500) as f32;
        text.chars()
            .map(|c| {
                self.face
                    .glyph_index(c)
                    .and_then(|g| self.face.glyph_hor_advance(g))
                    .map(f32::from)
                    .unwrap_or(fallback)
            })
            .sum::<f32>()
            * size
            / self.upem
    }

    /// Lines of at most `width`; words longer than a line are cut by characters. Control
    /// characters (from device banners) are dropped, tabs become spaces.
    fn wrap(&self, text: &str, size: f32, width: f32) -> Vec<String> {
        let text: String = text
            .chars()
            .filter_map(|c| match c {
                '\t' => Some(' '),
                '\n' => Some('\n'),
                c if c.is_control() => None,
                c => Some(c),
            })
            .collect();
        let mut lines = Vec::new();
        for para in text.split('\n') {
            let mut line = String::new();
            for word in para.split(' ') {
                let candidate = if line.is_empty() {
                    word.to_owned()
                } else {
                    format!("{line} {word}")
                };
                if self.width(&candidate, size) <= width {
                    line = candidate;
                    continue;
                }
                if !line.is_empty() {
                    lines.push(std::mem::take(&mut line));
                }
                let mut piece = String::new();
                for c in word.chars() {
                    piece.push(c);
                    if self.width(&piece, size) > width {
                        piece.pop();
                        lines.push(std::mem::take(&mut piece));
                        piece.push(c);
                    }
                }
                line = piece;
            }
            lines.push(line);
        }
        lines
    }

    fn ellipsize(&self, text: &str, size: f32, width: f32) -> String {
        if self.width(text, size) <= width {
            return text.to_owned();
        }
        let mut s: String = text.to_owned();
        while !s.is_empty() && self.width(&format!("{s}…"), size) > width {
            s.pop();
        }
        format!("{s}…")
    }
}

enum Op {
    Text {
        x: f32,
        y: f32,
        size: f32,
        text: String,
        color: (u8, u8, u8),
        bold: bool,
    },
    Rect {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        color: (u8, u8, u8),
    },
    Image {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        index: usize,
    },
}

struct Layout<'a> {
    m: &'a Metrics,
    pages: Vec<Vec<Op>>,
    y: f32,
    title: String,
}

impl<'a> Layout<'a> {
    fn new(m: &'a Metrics, title: &str) -> Self {
        Self {
            m,
            pages: vec![Vec::new()],
            y: TOP,
            title: title.to_owned(),
        }
    }

    fn ops(&mut self) -> &mut Vec<Op> {
        if self.pages.is_empty() {
            self.pages.push(Vec::new());
        }
        let last = self.pages.len() - 1;
        &mut self.pages[last]
    }

    fn new_page(&mut self) {
        self.pages.push(Vec::new());
        self.y = TOP;
    }

    /// Starts a new page when `h` does not fit any more.
    fn need(&mut self, h: f32) -> bool {
        if self.y + h > BOTTOM {
            self.new_page();
            true
        } else {
            false
        }
    }

    fn text(&mut self, x: f32, size: f32, text: &str, color: (u8, u8, u8), bold: bool) {
        let y = self.y;
        self.ops().push(Op::Text {
            x,
            y,
            size,
            text: text.to_owned(),
            color,
            bold,
        });
    }

    fn paragraph(&mut self, text: &str, size: f32, color: (u8, u8, u8), bold: bool) {
        let lh = size * 1.4;
        for line in self.m.wrap(text, size, CONTENT_W) {
            self.need(lh);
            self.y += lh;
            self.text(MARGIN, size, &line, color, bold);
        }
    }

    fn heading(&mut self, text: &str) {
        self.need(60.0);
        self.y += 16.0;
        self.paragraph(text, 14.0, paper::ACCENT, true);
        self.y += 6.0;
    }

    fn kpis(&mut self, kpis: &[(String, String)]) {
        let cols = 3;
        let w = (CONTENT_W - 2.0 * 10.0) / cols as f32;
        let h = 46.0;
        for row in kpis.chunks(cols) {
            self.need(h + 10.0);
            for (i, (k, v)) in row.iter().enumerate() {
                let x = MARGIN + i as f32 * (w + 10.0);
                let y = self.y;
                self.ops().push(Op::Rect {
                    x,
                    y,
                    w,
                    h,
                    color: paper::STRIPE,
                });
                let label = self.m.ellipsize(k, 8.5, w - 16.0);
                let value = self.m.ellipsize(v, 16.0, w - 16.0);
                self.ops().push(Op::Text {
                    x: x + 8.0,
                    y: y + 15.0,
                    size: 8.5,
                    text: label,
                    color: paper::DIM,
                    bold: false,
                });
                self.ops().push(Op::Text {
                    x: x + 8.0,
                    y: y + 36.0,
                    size: 16.0,
                    text: value,
                    color: paper::TEXT,
                    bold: true,
                });
            }
            self.y += h + 10.0;
        }
    }

    fn image(&mut self, index: usize, title: &str, px: (u32, u32)) {
        let w = CONTENT_W;
        let h = (w * px.1 as f32 / px.0.max(1) as f32).min(BOTTOM - TOP - 30.0);
        self.need(h + 30.0);
        self.y += 14.0;
        self.text(MARGIN, 10.0, title, paper::TEXT, true);
        self.y += 6.0;
        let y = self.y;
        self.ops().push(Op::Image {
            x: MARGIN,
            y,
            w,
            h,
            index,
        });
        self.y += h + 6.0;
    }

    fn table(&mut self, s: &ReportSection) {
        self.heading(&s.title);
        if let Some(n) = &s.note {
            self.paragraph(n, 9.0, paper::DIM, false);
            self.y += 4.0;
        }
        let n = s.columns.len().max(1);
        let size = if n > 7 {
            7.0
        } else if n > 5 {
            7.5
        } else {
            8.5
        };
        let lh = size * 1.35;
        // column widths: share of the widest content (capped), at least the header
        let mut want: Vec<f32> = s
            .columns
            .iter()
            .map(|c| self.m.width(c, size) + 10.0)
            .collect();
        for r in s.rows.iter().take(300) {
            for (i, cell) in r.iter().enumerate().take(n) {
                let w = self.m.width(cell, size).min(220.0) + 10.0;
                if w > want[i] {
                    want[i] = w;
                }
            }
        }
        let total: f32 = want.iter().sum();
        let widths: Vec<f32> = want.iter().map(|w| w / total * CONTENT_W).collect();
        let header = |me: &mut Layout| {
            let h = lh + 6.0;
            let y = me.y;
            me.ops().push(Op::Rect {
                x: MARGIN,
                y,
                w: CONTENT_W,
                h,
                color: paper::HEAD,
            });
            let mut x = MARGIN;
            for (i, c) in s.columns.iter().enumerate() {
                let t = me.m.ellipsize(c, size, widths[i] - 6.0);
                me.ops().push(Op::Text {
                    x: x + 3.0,
                    y: y + lh + 1.0,
                    size,
                    text: t,
                    color: paper::TEXT,
                    bold: true,
                });
                x += widths[i];
            }
            me.y += h;
        };
        self.need(lh * 3.0);
        header(self);
        if s.rows.is_empty() {
            self.paragraph("Keine Einträge.", size, paper::DIM, false);
        }
        for (ri, r) in s.rows.iter().enumerate() {
            let cells: Vec<Vec<String>> = (0..n)
                .map(|i| {
                    let text = r.get(i).map(String::as_str).unwrap_or("");
                    let mut lines = self.m.wrap(text, size, widths[i] - 6.0);
                    if lines.len() > 6 {
                        lines.truncate(6);
                        if let Some(last) = lines.last_mut() {
                            *last = self
                                .m
                                .ellipsize(&format!("{last} …"), size, widths[i] - 6.0);
                        }
                    }
                    lines
                })
                .collect();
            let rows = cells.iter().map(Vec::len).max().unwrap_or(1).max(1);
            let h = rows as f32 * lh + 4.0;
            if self.need(h) {
                header(self);
            }
            let y = self.y;
            if ri % 2 == 1 {
                self.ops().push(Op::Rect {
                    x: MARGIN,
                    y,
                    w: CONTENT_W,
                    h,
                    color: paper::STRIPE,
                });
            }
            let mut x = MARGIN;
            for (i, lines) in cells.iter().enumerate() {
                for (li, line) in lines.iter().enumerate() {
                    self.ops().push(Op::Text {
                        x: x + 3.0,
                        y: y + 2.0 + (li as f32 + 1.0) * lh - 2.0,
                        size,
                        text: line.clone(),
                        color: paper::TEXT,
                        bold: false,
                    });
                }
                x += widths[i];
            }
            self.y += h;
        }
        self.y += 4.0;
        let y = self.y;
        self.ops().push(Op::Rect {
            x: MARGIN,
            y,
            w: CONTENT_W,
            h: 0.6,
            color: paper::RULE,
        });
    }
}

fn color((r, g, b): (u8, u8, u8)) -> rgb::Color {
    rgb::Color::new(r, g, b)
}

fn fill(c: (u8, u8, u8)) -> Fill {
    Fill {
        paint: color(c).into(),
        opacity: NormalizedF32::ONE,
        rule: Default::default(),
    }
}

/// Decodes the charts of the frontend: PNG only, size checked.
pub fn decode_charts(charts: &[ChartImage]) -> AppResult<Vec<(String, Vec<u8>)>> {
    if charts.len() > MAX_CHARTS {
        return Err(AppError::invalid("zu viele Diagramme"));
    }
    charts
        .iter()
        .map(|c| {
            let raw = c
                .png_base64
                .strip_prefix("data:image/png;base64,")
                .unwrap_or(&c.png_base64);
            if raw.len() > MAX_CHART_BYTES * 4 / 3 + 4 {
                return Err(AppError::invalid("ein Diagramm ist zu groß"));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(raw.trim())
                .map_err(|_| AppError::invalid("ein Diagramm ist kein gültiges PNG"))?;
            if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Err(AppError::invalid("ein Diagramm ist kein gültiges PNG"));
            }
            let title: String = c
                .title
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect();
            Ok((title, bytes))
        })
        .collect()
}

pub fn to_pdf(data: &ReportData, charts: &[(String, Vec<u8>)]) -> AppResult<Vec<u8>> {
    let regular: &'static [u8] = epaint_default_fonts::UBUNTU_LIGHT;
    let m = Metrics::new(regular)?;
    let font = Font::new(regular.into(), 0)
        .ok_or_else(|| AppError::new(ErrorCode::ExportFailed, "Schrift nicht lesbar"))?;
    let images: Vec<Image> = charts
        .iter()
        .map(|(_, png)| {
            Image::from_png(png.clone().into(), true)
                .map_err(|e| AppError::invalid(format!("Diagramm: {e}")))
        })
        .collect::<AppResult<_>>()?;

    let mut l = Layout::new(&m, &data.title);
    // cover
    l.y = 200.0;
    l.paragraph(&data.title, 26.0, paper::TEXT, true);
    l.y += 10.0;
    l.paragraph(
        &format!("Projekt: {}", data.project),
        13.0,
        paper::DIM,
        false,
    );
    l.paragraph(
        &format!(
            "Zeitraum: {} bis {}",
            data.from_ms
                .map(chrono_like)
                .unwrap_or_else(|| "Beginn".into()),
            data.to_ms
                .map(chrono_like)
                .unwrap_or_else(|| "heute".into())
        ),
        11.0,
        paper::DIM,
        false,
    );
    l.paragraph(
        &format!(
            "Erstellt: {} (UTC) · Network Commander {}",
            chrono_like(data.created_at),
            data.app_version
        ),
        11.0,
        paper::DIM,
        false,
    );
    l.new_page();
    l.heading("Zusammenfassung");
    for p in &data.summary {
        l.paragraph(p, 10.5, paper::TEXT, false);
        l.y += 4.0;
    }
    if !data.kpis.is_empty() {
        l.heading("Kennzahlen");
        l.kpis(&data.kpis);
    }
    if !images.is_empty() {
        l.heading("Diagramme");
        for (i, img) in images.iter().enumerate() {
            l.image(i, &charts[i].0, img.size());
        }
    }
    for s in &data.sections {
        l.table(s);
    }

    let mut doc = Document::new();
    doc.set_metadata(
        Metadata::new()
            .title(data.title.clone())
            .creator(format!("Network Commander {}", data.app_version))
            .language("de".into()),
    );
    let total = l.pages.len();
    for (pi, ops) in l.pages.iter().enumerate() {
        let settings = PageSettings::from_wh(PAGE_W, PAGE_H)
            .ok_or_else(|| AppError::new(ErrorCode::ExportFailed, "Seitengröße"))?;
        let mut page = doc.start_page_with(settings);
        let mut surface = page.surface();
        let draw_text = |surface: &mut krilla::surface::Surface,
                         x: f32,
                         y: f32,
                         size: f32,
                         t: &str,
                         c,
                         bold: bool| {
            surface.set_fill(Some(fill(c)));
            surface.set_stroke(bold.then(|| Stroke {
                paint: color(c).into(),
                width: size * 0.03,
                ..Default::default()
            }));
            surface.draw_text(
                Point::from_xy(x, y),
                font.clone(),
                size,
                t,
                false,
                TextDirection::Auto,
            );
            surface.set_stroke(None);
        };
        if pi > 0 {
            let header = m.ellipsize(&l.title, 8.0, CONTENT_W - 80.0);
            draw_text(&mut surface, MARGIN, 34.0, 8.0, &header, paper::DIM, false);
            let num = format!("Seite {} von {}", pi + 1, total);
            let w = m.width(&num, 8.0);
            draw_text(
                &mut surface,
                PAGE_W - MARGIN - w,
                PAGE_H - 28.0,
                8.0,
                &num,
                paper::DIM,
                false,
            );
            if let Some(rect) = Rect::from_xywh(MARGIN, 40.0, CONTENT_W, 0.6) {
                let mut pb = PathBuilder::new();
                pb.push_rect(rect);
                if let Some(path) = pb.finish() {
                    surface.set_fill(Some(fill(paper::RULE)));
                    surface.draw_path(&path);
                }
            }
        }
        for op in ops {
            match op {
                Op::Text {
                    x,
                    y,
                    size,
                    text,
                    color: c,
                    bold,
                } => draw_text(&mut surface, *x, *y, *size, text, *c, *bold),
                Op::Rect {
                    x,
                    y,
                    w,
                    h,
                    color: c,
                } => {
                    if let Some(rect) = Rect::from_xywh(*x, *y, *w, *h) {
                        let mut pb = PathBuilder::new();
                        pb.push_rect(rect);
                        if let Some(path) = pb.finish() {
                            surface.set_fill(Some(fill(*c)));
                            surface.draw_path(&path);
                        }
                    }
                }
                Op::Image { x, y, w, h, index } => {
                    if let (Some(img), Some(size)) = (images.get(*index), Size::from_wh(*w, *h)) {
                        surface.push_transform(&Transform::from_translate(*x, *y));
                        surface.draw_image(img.clone(), size);
                        surface.pop();
                    }
                }
            }
        }
        surface.finish();
        page.finish();
    }
    doc.finish()
        .map_err(|e| AppError::new(ErrorCode::ExportFailed, format!("PDF: {e:?}")))
}

// ---------------------------------------------------------------- files

fn canonical_target(path: &Path) -> Option<PathBuf> {
    if let Ok(c) = path.canonicalize() {
        return Some(c);
    }
    let parent = path.parent()?.canonicalize().ok()?;
    Some(parent.join(path.file_name()?))
}

/// The target must not be the database (with its WAL files) or a capture file.
pub fn check_target(target: &Path, database: &Path, captures: &[String]) -> AppResult<()> {
    if target.is_dir() {
        return Err(AppError::invalid("das Ziel ist ein Ordner"));
    }
    let t = canonical_target(target)
        .ok_or_else(|| AppError::invalid("der Zielordner existiert nicht"))?;
    let mut protected: Vec<PathBuf> = Vec::new();
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut p = database.as_os_str().to_owned();
        p.push(suffix);
        protected.push(PathBuf::from(p));
    }
    protected.extend(captures.iter().map(PathBuf::from));
    for p in protected {
        if canonical_target(&p).is_some_and(|c| c == t) {
            return Err(AppError::invalid(
                "dieses Ziel darf nicht überschrieben werden (Datenbank oder Mitschnitt)",
            ));
        }
    }
    Ok(())
}

fn part_path(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "export".into());
    target.with_file_name(format!(".{name}.{}.part", std::process::id()))
}

/// Writes `bytes` beside `target` and renames at the end; on error nothing is left behind.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> AppResult<()> {
    let part = part_path(target);
    let result = (|| {
        let mut f = std::fs::File::create(&part)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&part, target)
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&part);
        return Err(AppError::from_io(&e, target));
    }
    Ok(())
}

/// Copies a capture file atomically; a file deleted outside the app is `NotFound`.
pub fn copy_atomic(source: &Path, target: &Path) -> AppResult<u64> {
    if !source.is_file() {
        return Err(AppError::new(
            ErrorCode::NotFound,
            "die Mitschnitt-Datei ist nicht mehr vorhanden",
        )
        .with_path(source));
    }
    let part = part_path(target);
    let result = (|| -> std::io::Result<u64> {
        let mut src = std::fs::File::open(source)?;
        let mut dst = std::fs::File::create(&part)?;
        let n = std::io::copy(&mut src, &mut dst)?;
        dst.sync_all()?;
        drop(dst);
        std::fs::rename(&part, target)?;
        Ok(n)
    })();
    match result {
        Ok(n) => Ok(n),
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            Err(AppError::from_io(&e, target))
        }
    }
}

/// File extension of a format.
pub fn extension(format: &str) -> &'static str {
    match format {
        "pdf" => "pdf",
        "csv" => "csv",
        "json" => "json",
        "xml" => "xml",
        _ => "pcapng",
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use quick_xml::Reader;

    pub const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAEUlEQVR4nGNQSDiAFTFQTwIAvM0oAa4DL1UAAAAASUVORK5CYII=";

    fn data(rows: usize) -> ReportData {
        ReportData {
            schema_version: 1,
            title: "Prüfbericht <Büro> & \"Lager\"".into(),
            project: "Büro München".into(),
            from_ms: Some(0),
            to_ms: Some(86_400_000),
            created_at: 1_764_288_000_000,
            app_version: "0.1.0".into(),
            summary: vec!["Größe, Übersicht – äöü ß.".into()],
            kpis: vec![
                ("Geräte".into(), "42".into()),
                ("Ports".into(), "-3".into()),
            ],
            sections: vec![ReportSection {
                key: "hosts-1".into(),
                title: "Geräte".into(),
                note: Some("Ziele: 10.0.0.0/24".into()),
                columns: vec!["IP".into(), "Banner".into()],
                rows: (0..rows)
                    .map(|i| {
                        vec![
                            format!("10.0.{}.{}", i / 250, i % 250),
                            format!("=HYPERLINK(\"x\") <b>&\nZeile {i}\u{1}, \"zitiert\""),
                        ]
                    })
                    .collect(),
            }],
        }
    }

    #[test]
    fn csv_fields_follow_rfc_4180_and_guard_formulas() {
        assert_eq!(csv_field("plain"), "plain");
        assert_eq!(csv_field("a,b"), "\"a,b\"");
        assert_eq!(csv_field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(csv_field("zwei\nZeilen"), "\"zwei\nZeilen\"");
        assert_eq!(csv_field("=1+2"), "'=1+2");
        assert_eq!(csv_field("@SUM(A1)"), "'@SUM(A1)");
        assert_eq!(csv_field("+49 89"), "'+49 89");
        assert_eq!(csv_field("-3"), "-3", "numbers stay numbers");
        assert_eq!(csv_field("Größe"), "Größe");
        let csv = to_csv(&data(2));
        assert!(csv.starts_with('\u{feff}'));
        assert!(csv.contains("IP,Banner\r\n"));
        assert!(csv.contains("\"'=HYPERLINK(\"\"x\"\") <b>&\nZeile 0\u{1}, \"\"zitiert\"\"\""));
    }

    #[test]
    fn xml_is_well_formed_and_escaped() {
        let xml = to_xml(&data(3)).unwrap();
        assert!(!xml.contains('\u{1}'), "control characters are dropped");
        assert!(xml.contains("&lt;b&gt;&amp;"));
        let mut reader = Reader::from_str(&xml);
        let mut cells = 0;
        let mut texts = Vec::new();
        loop {
            match reader.read_event().unwrap() {
                Event::Eof => break,
                Event::Start(e) if e.name().as_ref() == "cell" => cells += 1,
                Event::Start(e) if e.name().as_ref() == "report" => {
                    let title = e
                        .attributes()
                        .flatten()
                        .find(|a| a.key.as_ref() == "title")
                        .unwrap();
                    assert_eq!(
                        title
                            .normalized_value(quick_xml::XmlVersion::Implicit1_0)
                            .unwrap(),
                        "Prüfbericht <Büro> & \"Lager\""
                    );
                }
                Event::Text(t) => texts.push(t.xml10_content().into_owned()),
                _ => {}
            }
        }
        assert_eq!(cells, 6);
        assert!(texts.iter().any(|t| t.contains("Größe")));
    }

    #[test]
    fn json_carries_schema_and_metadata() {
        let json = to_json(&data(1), &["Traffic".into()]).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["format"], "network-commander-report");
        assert_eq!(v["schemaVersion"], 1);
        assert_eq!(v["report"]["sections"][0]["rows"][0][0], "10.0.0.0");
        assert_eq!(v["charts"][0], "Traffic");
    }

    #[test]
    fn pdf_has_pages_umlauts_tables_and_an_image() {
        let charts = decode_charts(&[ChartImage {
            title: "Bandbreite".into(),
            png_base64: format!("data:image/png;base64,{PNG}"),
        }])
        .unwrap();
        let pdf = to_pdf(&data(300), &charts).unwrap();
        if let Ok(dir) = std::env::var("NC_PDF_OUT") {
            std::fs::write(std::path::Path::new(&dir).join("report-test.pdf"), &pdf).unwrap();
        }
        assert!(pdf.starts_with(b"%PDF-"));
        assert!(pdf.len() > 10_000);
        let text = String::from_utf8_lossy(&pdf);
        let pages: usize = text
            .split("/Count ")
            .nth(1)
            .and_then(|r| r.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|n| n.parse().ok())
            .unwrap_or(0);
        assert!(pages >= 5, "300 rows need several pages, got {pages}");
        assert_eq!(
            text.matches("/Type/Page\n").count()
                + text.matches("/Type/Page/").count()
                + text.matches("/Type/Page>").count()
                + text.matches("/Type/Page ").count(),
            pages
        );
        assert!(text.contains("/Subtype/Image"));
        // the font is embedded (subset), not referenced
        assert!(text.contains("/FontFile2"));
    }

    #[test]
    fn bad_charts_are_refused() {
        let not_png = ChartImage {
            title: "x".into(),
            png_base64: base64::engine::general_purpose::STANDARD.encode(b"GIF89a....."),
        };
        assert!(decode_charts(&[not_png]).is_err());
        let garbage = ChartImage {
            title: "x".into(),
            png_base64: "%%%".into(),
        };
        assert!(decode_charts(&[garbage]).is_err());
        let many: Vec<ChartImage> = (0..11)
            .map(|_| ChartImage {
                title: "x".into(),
                png_base64: PNG.into(),
            })
            .collect();
        assert!(decode_charts(&many).is_err());
    }

    #[test]
    fn the_target_is_never_the_database_or_a_capture() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("network-commander.sqlite");
        std::fs::write(&db, b"x").unwrap();
        let cap = dir.path().join("captures").join("a.pcapng");
        std::fs::create_dir_all(cap.parent().unwrap()).unwrap();
        std::fs::write(&cap, b"x").unwrap();
        let caps = vec![cap.display().to_string()];
        assert!(check_target(&db, &db, &caps).is_err());
        assert!(
            check_target(&dir.path().join("network-commander.sqlite-wal"), &db, &caps).is_err()
        );
        assert!(check_target(
            &dir.path().join("captures/../captures/a.pcapng"),
            &db,
            &caps
        )
        .is_err());
        assert!(check_target(dir.path(), &db, &caps).is_err(), "a folder");
        assert!(check_target(&dir.path().join("nope/x.pdf"), &db, &caps).is_err());
        assert!(check_target(&dir.path().join("report.pdf"), &db, &caps).is_ok());
    }

    #[test]
    fn writes_atomically_and_leaves_nothing_on_error() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("r.csv");
        write_atomic(&target, b"a,b\r\n").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"a,b\r\n");
        write_atomic(&target, b"neu").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"neu");
        assert!(write_atomic(&dir.path().join("missing/r.csv"), b"x").is_err());
        let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(left.len(), 1, "no .part file stays");
        let gone = copy_atomic(&dir.path().join("weg.pcapng"), &dir.path().join("c.pcapng"));
        assert_eq!(gone.unwrap_err().code, ErrorCode::NotFound);
        assert_eq!(
            copy_atomic(&target, &dir.path().join("c.pcapng")).unwrap(),
            3
        );
    }
}
