//! Byte-only document extraction. Untrusted inputs should run in the isolated
//! service. No graph, model, network, or UI dependencies.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Cursor, Read};

pub const MAX_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_UNITS: usize = 100;
pub const MAX_CHARS: usize = 120_000;
pub const MAX_BLOCKS: usize = 2048;
const MAX_EXPANDED: u64 = 40 * 1024 * 1024;
pub const PARSER_VERSION: &str = concat!("nela-document-parser/", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slide: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cell_range: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Block {
    pub id: String,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location: Option<Location>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Complete,
    Partial,
    Unreadable,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParseResult {
    pub hash: String,
    pub parser_version: String,
    pub status: Status,
    pub blocks: Vec<Block>,
    pub warnings: Vec<String>,
}

impl ParseResult {
    pub fn unreadable(bytes: &[u8], warning: &str) -> Self {
        let mut result = Self::new(bytes);
        result.warnings.push(warning.into());
        result
    }
    fn new(bytes: &[u8]) -> Self {
        Self {
            hash: hex::encode(Sha256::digest(bytes)),
            parser_version: PARSER_VERSION.into(),
            status: Status::Unreadable,
            blocks: vec![],
            warnings: vec![],
        }
    }
    pub fn warn(&mut self, warning: impl Into<String>) {
        let warning = warning.into();
        if !self.warnings.contains(&warning) {
            self.warnings.push(warning);
        }
    }
    /// Unicode scalar character cap. Text offsets are UTF-8 byte offsets.
    pub fn push(&mut self, text: &str, mut location: Option<Location>) {
        if self.blocks.len() >= MAX_BLOCKS {
            self.warn("block_limit: only first 2048 blocks read");
            return;
        }
        let used: usize = self.blocks.iter().map(|b| b.text.chars().count()).sum();
        let remaining = MAX_CHARS.saturating_sub(used);
        if text.chars().count() > remaining {
            self.warn("character_limit: output truncated at 120000 characters");
        }
        let truncated = text.chars().count() > remaining;
        let text: String = text.chars().take(remaining).collect();
        if text.trim().is_empty() {
            return;
        }
        if truncated {
            if let Some(ref mut loc) = location {
                if let Some(start) = loc.start {
                    loc.end = Some(start + text.len());
                }
            }
        }
        let id = hex::encode(Sha256::digest(
            format!("{}:{}:{}", self.hash, self.blocks.len(), text).as_bytes(),
        ));
        self.blocks.push(Block { id, text, location });
    }
    pub fn full(&self) -> bool {
        self.blocks.len() >= MAX_BLOCKS
            || self
                .blocks
                .iter()
                .map(|b| b.text.chars().count())
                .sum::<usize>()
                >= MAX_CHARS
    }
    pub fn warn_remaining(&mut self, source: &str) {
        let limit = if self.blocks.len() >= MAX_BLOCKS {
            "block_limit"
        } else {
            "character_limit"
        };
        self.warn(format!("{limit}: remaining {source} not read"));
    }
    pub fn finish(&mut self) {
        self.status = if self.blocks.is_empty() {
            Status::Unreadable
        } else if self.warnings.is_empty() {
            Status::Complete
        } else {
            Status::Partial
        };
    }
}

pub fn format(filename: &str, mime: &str) -> Result<String, &'static str> {
    // Metadata only: never open, resolve or use this name as a temporary path.
    if filename.is_empty() || filename.len() > 255 || filename.contains(['/', '\\', '\0']) {
        return Err("invalid_filename");
    }
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let expected = match ext.as_str() {
        "pdf" => "application/pdf",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "txt" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        _ => return Err("unsupported_format"),
    };
    let mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if mime != expected
        && mime != "application/octet-stream"
        && !(matches!(ext.as_str(), "md" | "markdown" | "csv") && mime == "text/plain")
    {
        return Err("mime_mismatch");
    }
    Ok(ext)
}

pub fn parse(bytes: &[u8], filename: &str, mime: &str) -> ParseResult {
    let mut out = ParseResult::new(bytes);
    if bytes.len() > MAX_BYTES {
        out.warn("input_limit: maximum 10 MiB");
        return out;
    }
    let ext = match format(filename, mime) {
        Ok(ext) => ext,
        Err(e) => {
            out.warn(e);
            return out;
        }
    };
    let result = match ext.as_str() {
        "pdf" => pdf(bytes, &mut out),
        "docx" | "pptx" | "xlsx" => office(bytes, &ext, &mut out),
        "csv" => csv_text(bytes, &mut out),
        "html" | "htm" => html(bytes, &mut out),
        _ => text(bytes, &mut out),
    };
    if let Err(e) = result {
        out.warn(e);
    }
    if out.blocks.is_empty() && out.warnings.is_empty() {
        out.warn("no_readable_text");
    }
    out.finish();
    out
}

fn text(bytes: &[u8], out: &mut ParseResult) -> Result<(), String> {
    let input = std::str::from_utf8(bytes).map_err(|_| "invalid_utf8")?;
    if input.contains('\0') {
        return Err("binary_text_input".into());
    }
    let mut offset = 0;
    // Shared desktop paragraph extraction, with exact UTF-8 byte offsets.
    for paragraph in input.split("\n\n") {
        let trimmed = paragraph.trim();
        let start = offset + paragraph.len() - paragraph.trim_start().len();
        out.push(
            trimmed,
            Some(Location {
                start: Some(start),
                end: Some(start + trimmed.len()),
                ..Default::default()
            }),
        );
        offset += paragraph.len() + 2;
        if out.full() {
            if offset < input.len() {
                out.warn_remaining("text");
            }
            break;
        }
    }
    Ok(())
}

fn csv_text(bytes: &[u8], out: &mut ParseResult) -> Result<(), String> {
    std::str::from_utf8(bytes).map_err(|_| "invalid_utf8")?;
    let mut reader = csv::ReaderBuilder::new()
        .has_headers(false)
        .from_reader(bytes);
    for (i, row) in reader.records().enumerate() {
        if i >= 10_000 {
            out.warn("row_limit: remaining CSV rows not read");
            break;
        }
        let row = row.map_err(|_| "invalid_csv")?;
        out.push(
            &row.iter().collect::<Vec<_>>().join(" | "),
            Some(Location {
                section: Some(format!("Row {}", i + 1)),
                ..Default::default()
            }),
        );
        if out.full() {
            out.warn_remaining("CSV rows");
            break;
        }
    }
    Ok(())
}

fn html(bytes: &[u8], out: &mut ParseResult) -> Result<(), String> {
    use scraper::{Html, Selector};
    let input = std::str::from_utf8(bytes).map_err(|_| "invalid_utf8")?;
    let doc = Html::parse_document(input);
    let selector = Selector::parse("body").unwrap();
    let root = doc
        .select(&selector)
        .next()
        .unwrap_or_else(|| doc.root_element());
    let mut content = String::new();
    let mut characters = 0;
    for node in root.descendants() {
        if node.ancestors().any(|n| {
            n.value()
                .as_element()
                .is_some_and(|e| matches!(e.name(), "script" | "style" | "noscript" | "template"))
        }) {
            continue;
        }
        if let Some(t) = node.value().as_text() {
            characters += t.chars().count() + 1;
            content.push_str(t);
            content.push('\n');
        }
        if characters > MAX_CHARS {
            out.warn("character_limit: remaining HTML not read");
            break;
        }
    }
    out.push(
        content.trim(),
        Some(Location {
            section: Some("Document".into()),
            ..Default::default()
        }),
    );
    Ok(())
}

fn checked_zip(bytes: &[u8]) -> Result<zip::ZipArchive<Cursor<&[u8]>>, String> {
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "invalid_office_archive")?;
    if zip.len() > 2048 {
        return Err("archive_entry_limit".into());
    }
    let mut total = 0u64;
    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|_| "encrypted_or_invalid_archive")?;
        if entry.enclosed_name().is_none() || entry.is_symlink() {
            return Err("unsafe_archive_entry".into());
        }
        total = total
            .checked_add(entry.size())
            .ok_or("archive_expansion_limit")?;
        if total > MAX_EXPANDED
            || entry.size() > 16 * 1024 * 1024
            || entry.size() > entry.compressed_size().max(1) * 200
        {
            return Err("archive_expansion_limit".into());
        }
        let expected = entry.size();
        let actual = std::io::copy(&mut entry.by_ref().take(expected + 1), &mut std::io::sink())
            .map_err(|_| "invalid_archive_entry")?;
        if actual != expected {
            return Err("invalid_archive_size".into());
        }
    }
    Ok(zip)
}

fn read_xml(zip: &mut zip::ZipArchive<Cursor<&[u8]>>, name: &str) -> Result<String, String> {
    let mut entry = zip.by_name(name).map_err(|_| "missing_office_xml")?;
    let mut xml = String::new();
    entry
        .read_to_string(&mut xml)
        .map_err(|_| "invalid_office_xml")?;
    Ok(xml)
}

/// Shared DOCX/DrawingML text-run grouping, also used by the desktop PPTX adapter.
/// XML is data; doctypes and unresolved entities are rejected, never fetched.
pub fn office_paragraphs(xml: &str) -> Result<Vec<String>, String> {
    if xml.len() > 16 * 1024 * 1024 {
        return Err("office_xml_limit".into());
    }
    use quick_xml::{events::Event, Reader};
    let mut reader = Reader::from_str(xml);
    let mut in_text = false;
    let mut current = String::new();
    let mut paragraphs = Vec::new();
    loop {
        match reader.read_event().map_err(|_| "invalid_office_xml")? {
            Event::Start(e) if e.local_name().as_ref() == b"t" => in_text = true,
            Event::Text(t) if in_text => {
                current.push_str(&t.unescape().map_err(|_| "invalid_xml_entity")?)
            }
            Event::CData(t) if in_text => {
                current.push_str(std::str::from_utf8(t.as_ref()).map_err(|_| "invalid_office_xml")?)
            }
            Event::End(e) if e.local_name().as_ref() == b"t" => in_text = false,
            Event::End(e) if e.local_name().as_ref() == b"p" => {
                if !current.trim().is_empty() {
                    paragraphs.push(current.trim().to_string());
                }
                current.clear();
            }
            Event::Empty(e) if matches!(e.local_name().as_ref(), b"tab" | b"br") => {
                current.push(' ')
            }
            Event::DocType(_) => return Err("xml_doctype_not_allowed".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    if paragraphs.is_empty() && !current.trim().is_empty() {
        paragraphs.push(current.split_whitespace().collect::<Vec<_>>().join(" "));
    }
    Ok(paragraphs)
}

fn office(bytes: &[u8], ext: &str, out: &mut ParseResult) -> Result<(), String> {
    let mut zip = checked_zip(bytes)?;
    match ext {
        "docx" => {
            let xml = read_xml(&mut zip, "word/document.xml")?;
            for p in office_paragraphs(&xml)? {
                out.push(
                    &p,
                    Some(Location {
                        section: Some("Document".into()),
                        ..Default::default()
                    }),
                );
                if out.full() {
                    out.warn_remaining("DOCX paragraphs");
                    break;
                }
            }
            if zip.file_names().any(|n| {
                n.starts_with("word/header")
                    || n.starts_with("word/footer")
                    || matches!(n, "word/footnotes.xml" | "word/endnotes.xml")
            }) {
                out.warn(
                    "docx_auxiliary_parts_omitted: headers, footers and notes are not extracted",
                );
            }
        }
        "pptx" => {
            let slides = slide_order(&mut zip)?;
            if slides.len() > MAX_UNITS {
                out.warn("slide_limit: only first 100 slides read");
            }
            for (i, name) in slides.iter().take(MAX_UNITS).enumerate() {
                let xml = match read_xml(&mut zip, name) {
                    Ok(x) => x,
                    Err(e) => {
                        out.warn(format!("slide {}: {e}", i + 1));
                        continue;
                    }
                };
                let paragraphs = office_paragraphs(&xml)?;
                if paragraphs.is_empty() {
                    out.warn(format!(
                        "slide_no_text:{}: image-only or blank slide",
                        i + 1
                    ));
                }
                for p in paragraphs {
                    out.push(
                        &p,
                        Some(Location {
                            slide: Some(i + 1),
                            ..Default::default()
                        }),
                    );
                }
                if out.full() {
                    out.warn_remaining("slides");
                    break;
                }
            }
            if zip
                .file_names()
                .any(|n| n.starts_with("ppt/notesSlides/notesSlide") && n.ends_with(".xml"))
            {
                out.warn("presentation_notes_omitted");
            }
        }
        "xlsx" => {
            use calamine::{Reader, Xlsx};
            let mut book = Xlsx::new(Cursor::new(bytes)).map_err(|_| "invalid_workbook")?;
            let names = book.sheet_names().to_vec();
            if names.len() > MAX_UNITS {
                out.warn("sheet_limit: only first 100 sheets read");
            }
            for name in names.iter().take(MAX_UNITS) {
                if name.len() > 256 {
                    out.warn("sheet_name_limit: sheet omitted");
                    continue;
                }
                let range = match book.worksheet_range(name) {
                    Ok(r) => r,
                    Err(_) => {
                        out.warn("unreadable_sheet");
                        continue;
                    }
                };
                let (start_row, start_col) = range.start().unwrap_or((0, 0));
                for (r, row) in range.rows().enumerate() {
                    if r >= 10_000 {
                        out.warn("row_limit: remaining spreadsheet rows not read");
                        break;
                    }
                    let values: Vec<String> = row.iter().map(ToString::to_string).collect();
                    if values.iter().all(|s| s.is_empty()) {
                        continue;
                    }
                    out.push(
                        &values.join(" | "),
                        Some(Location {
                            sheet: Some(name.clone()),
                            cell_range: Some(format!(
                                "{}{}:{}{}",
                                column(start_col),
                                start_row as usize + r + 1,
                                column(start_col + row.len().saturating_sub(1) as u32),
                                start_row as usize + r + 1
                            )),
                            ..Default::default()
                        }),
                    );
                    if out.full() {
                        out.warn_remaining("spreadsheet cells");
                        break;
                    }
                }
                if out.full() {
                    break;
                }
            }
        }
        _ => unreachable!(),
    }
    Ok(())
}

fn column(mut n: u32) -> String {
    let mut chars = vec![];
    loop {
        chars.push((b'A' + (n % 26) as u8) as char);
        if n < 26 {
            break;
        }
        n = n / 26 - 1;
    }
    chars.into_iter().rev().collect()
}

fn slide_order(zip: &mut zip::ZipArchive<Cursor<&[u8]>>) -> Result<Vec<String>, String> {
    use quick_xml::{events::Event, Reader};
    let rels = read_xml(zip, "ppt/_rels/presentation.xml.rels")?;
    let mut reader = Reader::from_str(&rels);
    let mut targets = std::collections::HashMap::new();
    loop {
        match reader
            .read_event()
            .map_err(|_| "invalid_presentation_relationships")?
        {
            Event::Empty(e) | Event::Start(e) if e.local_name().as_ref() == b"Relationship" => {
                let mut id = String::new();
                let mut target = String::new();
                let mut external = false;
                for a in e.attributes() {
                    let a = a.map_err(|_| "invalid_relationship")?;
                    let value = a
                        .decode_and_unescape_value(reader.decoder())
                        .map_err(|_| "invalid_relationship")?
                        .into_owned();
                    match a.key.as_ref() {
                        b"Id" => id = value,
                        b"Target" => target = value,
                        b"TargetMode" => external = value == "External",
                        _ => {}
                    }
                }
                if !external && target.starts_with("slides/") && !target.contains("..") {
                    targets.insert(id, format!("ppt/{target}"));
                }
            }
            Event::DocType(_) => return Err("xml_doctype_not_allowed".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    let xml = read_xml(zip, "ppt/presentation.xml")?;
    let mut reader = Reader::from_str(&xml);
    let mut order = Vec::new();
    loop {
        match reader.read_event().map_err(|_| "invalid_presentation")? {
            Event::Empty(e) | Event::Start(e) if e.local_name().as_ref() == b"sldId" => {
                let mut found = false;
                for a in e.attributes() {
                    let a = a.map_err(|_| "invalid_presentation")?;
                    if a.key.as_ref() == b"r:id" {
                        let id = a
                            .decode_and_unescape_value(reader.decoder())
                            .map_err(|_| "invalid_presentation")?;
                        order.push(
                            targets
                                .get(id.as_ref())
                                .ok_or("missing_slide_relationship")?
                                .clone(),
                        );
                        found = true;
                    }
                }
                if !found {
                    return Err("missing_slide_relationship".into());
                }
            }
            Event::DocType(_) => return Err("xml_doctype_not_allowed".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(order)
}

fn pdf(bytes: &[u8], out: &mut ParseResult) -> Result<(), String> {
    if !bytes.starts_with(b"%PDF-") {
        return Err("invalid_pdf_signature".into());
    }
    let doc = lopdf::Document::load_mem(bytes).map_err(|_| "invalid_or_encrypted_pdf")?;
    if doc.is_encrypted() {
        return Err("encrypted_pdf".into());
    }
    let pages = doc.get_pages();
    if pages.len() > MAX_UNITS {
        out.warn("page_limit: only first 100 pages read");
    }
    for page in pages.keys().take(MAX_UNITS) {
        match doc.extract_text(&[*page]) {
            Ok(t) if !t.trim().is_empty() => out.push(
                t.trim(),
                Some(Location {
                    page: Some(*page as usize),
                    ..Default::default()
                }),
            ),
            _ => out.warn(format!("page_no_text:{page}: OCR required or page blank")),
        }
        if out.full() {
            out.warn_remaining("PDF pages");
            break;
        }
    }
    Ok(())
}
