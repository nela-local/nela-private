use nela_document_parser::{parse, Status, MAX_BYTES, MAX_CHARS};
use std::io::{Cursor, Write};

fn archive(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, text) in parts {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn text_markdown_offsets_and_stable_ids() {
    let bytes = "  résumé  \n\n# Work\n\nRust".as_bytes();
    for name in ["cv.txt", "cv.md"] {
        let a = parse(bytes, name, "text/plain");
        let b = parse(bytes, name, "text/plain");
        assert_eq!(a.status, Status::Complete);
        assert_eq!(a.blocks.len(), 3);
        assert_eq!(a.blocks[0].id, b.blocks[0].id);
        for block in a.blocks {
            let loc = block.location.unwrap();
            assert_eq!(
                &bytes[loc.start.unwrap()..loc.end.unwrap()],
                block.text.as_bytes()
            );
        }
    }
}

#[test]
fn unicode_output_cap_is_partial() {
    let input = "🦀".repeat(MAX_CHARS + 20);
    let result = parse(input.as_bytes(), "a.txt", "text/plain");
    assert_eq!(result.status, Status::Partial);
    assert_eq!(result.blocks[0].text.chars().count(), MAX_CHARS);
    assert_eq!(
        result.blocks[0].location.as_ref().unwrap().end,
        Some(MAX_CHARS * 4)
    );
}

#[test]
fn many_paragraphs_report_block_coverage() {
    let input = "hello\n\n".repeat(nela_document_parser::MAX_BLOCKS + 1);
    let r = parse(input.as_bytes(), "a.txt", "text/plain");
    assert_eq!(r.status, Status::Partial);
    assert_eq!(r.blocks.len(), nela_document_parser::MAX_BLOCKS);
    assert!(r.warnings.iter().any(|w| w.starts_with("block_limit:")));
}

#[test]
fn reject_binary_large_input_paths_and_mime_mismatch() {
    for (bytes, name, mime) in [
        (b"\xff".as_slice(), "a.txt", "text/plain"),
        (b"hello", "../a.txt", "text/plain"),
        (b"hello", "a.txt", "application/pdf"),
        (b"not pdf", "a.pdf", "application/pdf"),
        (b"hello", "a.exe", "text/plain"),
    ] {
        assert_eq!(parse(bytes, name, mime).status, Status::Unreadable);
    }
    assert_eq!(
        parse(&vec![b'a'; MAX_BYTES + 1], "a.txt", "text/plain").status,
        Status::Unreadable
    );
}

#[test]
fn docx_extracts_runs_and_reports_auxiliary_omissions() {
    let xml = "<w:document xmlns:w='w'><w:body><w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:t>world &amp; friends</w:t></w:r></w:p></w:body></w:document>";
    let result = parse(
        &archive(&[("word/document.xml", xml)]),
        "a.docx",
        "application/octet-stream",
    );
    assert_eq!(result.status, Status::Complete);
    assert_eq!(result.blocks[0].text, "Hello world & friends");
    let result = parse(
        &archive(&[
            ("word/document.xml", xml),
            ("word/header1.xml", "<header/>"),
        ]),
        "a.docx",
        "application/octet-stream",
    );
    assert_eq!(result.status, Status::Partial);
}

#[test]
fn unsafe_and_high_ratio_archives_are_rejected() {
    let unsafe_zip = archive(&[("../word/document.xml", "hello")]);
    let result = parse(&unsafe_zip, "a.docx", "application/octet-stream");
    assert!(result.warnings.iter().any(|w| w == "unsafe_archive_entry"));
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    zip.start_file(
        "word/document.xml",
        zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated),
    )
    .unwrap();
    zip.write_all(&vec![b'a'; 1_000_000]).unwrap();
    let result = parse(
        &zip.finish().unwrap().into_inner(),
        "a.docx",
        "application/octet-stream",
    );
    assert!(result
        .warnings
        .iter()
        .any(|w| w == "archive_expansion_limit"));
}

#[test]
fn pptx_uses_relationship_order_and_locations() {
    let bytes = archive(&[
        ("ppt/presentation.xml", "<p:presentation xmlns:p='p' xmlns:r='r'><p:sldIdLst><p:sldId id='1' r:id='second'/><p:sldId id='2' r:id='first'/></p:sldIdLst></p:presentation>"),
        ("ppt/_rels/presentation.xml.rels", "<Relationships><Relationship Id='first' Target='slides/slide1.xml'/><Relationship Id='second' Target='slides/slide2.xml'/></Relationships>"),
        ("ppt/slides/slide1.xml", "<a:p xmlns:a='a'><a:r><a:t>One</a:t></a:r></a:p>"),
        ("ppt/slides/slide2.xml", "<a:p xmlns:a='a'><a:r><a:t>二🦀</a:t></a:r></a:p>"),
    ]);
    let r = parse(&bytes, "a.pptx", "application/octet-stream");
    assert_eq!(r.status, Status::Complete);
    assert_eq!(r.blocks[0].text, "二🦀");
    assert_eq!(r.blocks[0].location.as_ref().unwrap().slide, Some(1));
}

#[test]
fn xlsx_preserves_actual_cell_coordinates() {
    let bytes = archive(&[
        ("_rels/.rels", "<Relationships xmlns='http://schemas.openxmlformats.org/package/2006/relationships'><Relationship Id='rId1' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument' Target='xl/workbook.xml'/></Relationships>"),
        ("xl/workbook.xml", "<workbook xmlns='http://schemas.openxmlformats.org/spreadsheetml/2006/main' xmlns:r='http://schemas.openxmlformats.org/officeDocument/2006/relationships'><sheets><sheet name='Skills' sheetId='1' r:id='rId1'/></sheets></workbook>"),
        ("xl/_rels/workbook.xml.rels", "<Relationships xmlns='http://schemas.openxmlformats.org/package/2006/relationships'><Relationship Id='rId1' Type='http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet' Target='worksheets/sheet1.xml'/></Relationships>"),
        ("xl/worksheets/sheet1.xml", "<worksheet xmlns='http://schemas.openxmlformats.org/spreadsheetml/2006/main'><sheetData><row r='3'><c r='B3' t='inlineStr'><is><t>Rust</t></is></c><c r='C3'><v>4</v></c></row></sheetData></worksheet>"),
    ]);
    let r = parse(&bytes, "a.xlsx", "application/octet-stream");
    assert_eq!(r.status, Status::Complete, "{:?}", r.warnings);
    assert_eq!(r.blocks[0].text, "Rust | 4");
    let loc = r.blocks[0].location.as_ref().unwrap();
    assert_eq!(loc.sheet.as_deref(), Some("Skills"));
    assert_eq!(loc.cell_range.as_deref(), Some("B3:C3"));
}

#[test]
fn csv_quotes_and_html_skip_executable_content() {
    let r = parse(b"name,skill\n\"Li, Wei\",Rust", "a.csv", "text/csv");
    assert_eq!(r.status, Status::Complete);
    assert_eq!(r.blocks[1].text, "Li, Wei | Rust");
    let r = parse(b"<html><body><script>steal()</script><p>Hello <b>world</b></p><style>hidden</style></body></html>", "a.html", "text/html");
    assert_eq!(r.status, Status::Complete);
    assert!(r.blocks[0].text.contains("world"));
    assert!(!r.blocks[0].text.contains("steal"));
    assert!(!r.blocks[0].text.contains("hidden"));
}

fn pdf(pages: usize) -> Vec<u8> {
    use lopdf::{
        content::{Content, Operation},
        dictionary, Document, Object, Stream,
    };
    let mut doc = Document::with_version("1.5");
    let root = doc.new_object_id();
    let font = doc.add_object(
        dictionary! {"Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica"},
    );
    let resources = doc.add_object(dictionary! {"Font" => dictionary! {"F1" => font}});
    let mut kids = vec![];
    for i in 0..pages {
        let content = Content {
            operations: vec![
                Operation::new("BT", vec![]),
                Operation::new("Tf", vec!["F1".into(), 12.into()]),
                Operation::new(
                    "Tj",
                    vec![Object::string_literal(format!("Page {}", i + 1))],
                ),
                Operation::new("ET", vec![]),
            ],
        };
        let stream = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
        let page =
            doc.add_object(dictionary! {"Type" => "Page", "Parent" => root, "Contents" => stream});
        kids.push(page.into());
    }
    doc.objects.insert(
        root,
        dictionary! {"Type" => "Pages", "Kids" => kids, "Count" => pages as i64,
        "Resources" => resources, "MediaBox" => vec![0.into(), 0.into(), 600.into(), 800.into()]}
        .into(),
    );
    let catalog = doc.add_object(dictionary! {"Type" => "Catalog", "Pages" => root});
    doc.trailer.set("Root", catalog);
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn pdf_page_locations_and_explicit_100_page_coverage() {
    let r = parse(&pdf(2), "a.pdf", "application/pdf");
    assert_eq!(r.status, Status::Complete);
    assert_eq!(r.blocks[1].location.as_ref().unwrap().page, Some(2));
    let r = parse(&pdf(101), "a.pdf", "application/pdf");
    assert_eq!(r.status, Status::Partial);
    assert_eq!(r.blocks.len(), 100);
    assert!(r.warnings.iter().any(|w| w.starts_with("page_limit:")));
}
