//! Real local HTTP + isolated worker, no production calls or model downloads.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const TOKEN: &str = "parser-test-only-token-32-characters";
struct Server {
    child: Child,
    addr: String,
    temp: tempfile::TempDir,
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Server {
    fn start(ocr: bool) -> Self {
        Self::start_with_timeout(ocr, 30)
    }
    fn start_with_timeout(ocr: bool, timeout: u64) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        drop(listener);
        let temp = tempfile::tempdir().unwrap();
        let child = Command::new(env!("CARGO_BIN_EXE_nela-parser-service"))
            .env("NELA_PARSER_TOKEN", TOKEN)
            .env("NELA_PARSER_BIND", &addr)
            .env("NELA_PARSER_OCR", if ocr { "1" } else { "0" })
            .env("NELA_PARSER_TIMEOUT_SECONDS", timeout.to_string())
            .env("TMPDIR", temp.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let server = Self { child, addr, temp };
        let start = Instant::now();
        while TcpStream::connect(&server.addr).is_err() {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "server failed to start"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        server
    }
    fn request(&self, token: &str, body: Value) -> (u16, Value) {
        let data = serde_json::to_vec(&body).unwrap();
        let mut conn = TcpStream::connect(&self.addr).unwrap();
        conn.set_read_timeout(Some(Duration::from_secs(35)))
            .unwrap();
        write!(conn, "POST /parse HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", data.len()).unwrap();
        conn.write_all(&data).unwrap();
        let mut response = String::new();
        conn.read_to_string(&mut response).unwrap();
        let (head, body) = response.split_once("\r\n\r\n").unwrap();
        (
            head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            serde_json::from_str(body).unwrap(),
        )
    }
}

fn request() -> Value {
    json!({"filename":"cv.txt","mimeType":"text/plain","data":STANDARD.encode("Hello 🦀\n\nWork")})
}

#[test]
fn authenticated_service_runs_byte_parser_in_worker() {
    let s = Server::start(false);
    let (status, body) = s.request(TOKEN, request());
    assert_eq!(status, 200);
    assert_eq!(body["status"], "complete", "{body}");
    assert_eq!(body["blocks"][0]["text"], "Hello 🦀");
    assert_eq!(body["blocks"][1]["location"]["start"], 12);
    assert_eq!(body["hash"].as_str().unwrap().len(), 64);
    assert!(body["parserVersion"]
        .as_str()
        .unwrap()
        .starts_with("nela-document-parser/"));
}

#[test]
fn auth_validation_ocr_and_path_rejection() {
    let s = Server::start(false);
    assert_eq!(s.request("wrong", request()).0, 401);
    let mut r = request();
    r["data"] = json!("%broken");
    assert_eq!(s.request(TOKEN, r).0, 400);
    let mut r = request();
    r["filename"] = json!("../../secret.txt");
    assert_eq!(s.request(TOKEN, r).0, 415);
    let mut r = request();
    r["ocr"] = json!(true);
    assert_eq!(s.request(TOKEN, r).1["error"], "ocr_disabled");
    let mut r = request();
    r["url"] = json!("https://example.invalid/cv");
    assert_eq!(s.request(TOKEN, r).0, 400);
    let r =
        json!({"filename":"cv.pdf","mimeType":"application/pdf","data":STANDARD.encode(b"broken")});
    assert_eq!(s.request(TOKEN, r).1["status"], "unreadable");
}

fn pdf(empty: bool) -> Vec<u8> {
    pdf_pages(empty, 1)
}

fn pdf_pages(empty: bool, count: usize) -> Vec<u8> {
    use lopdf::{
        content::{Content, Operation},
        dictionary, Document, Object, Stream,
    };
    let mut doc = Document::with_version("1.5");
    let pages = doc.new_object_id();
    let font =
        doc.add_object(dictionary! {"Type"=>"Font", "Subtype"=>"Type1", "BaseFont"=>"Helvetica"});
    let ops = if empty {
        vec![]
    } else {
        vec![
            Operation::new("BT", vec![]),
            Operation::new("Tf", vec!["F1".into(), 36.into()]),
            Operation::new("Td", vec![60.into(), 700.into()]),
            Operation::new("Tj", vec![Object::string_literal("CPU worker PDF")]),
            Operation::new("ET", vec![]),
        ]
    };
    let stream = doc.add_object(Stream::new(
        dictionary! {},
        Content { operations: ops }.encode().unwrap(),
    ));
    let mut kids: Vec<lopdf::Object> = vec![];
    for _ in 0..count {
        let page =
            doc.add_object(dictionary! {"Type"=>"Page", "Parent"=>pages, "Contents"=>stream});
        kids.push(page.into());
    }
    doc.objects.insert(pages, dictionary! {"Type"=>"Pages", "Kids"=>kids, "Count"=>count as i64,
        "Resources"=> dictionary! {"Font"=>dictionary! {"F1"=>font}}, "MediaBox"=>vec![0.into(),0.into(),600.into(),800.into()]}.into());
    let catalog = doc.add_object(dictionary! {"Type"=>"Catalog", "Pages"=>pages});
    doc.trailer.set("Root", catalog);
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    bytes
}

#[test]
fn pdf_is_parsed_inside_resource_limited_worker() {
    let s = Server::start(false);
    let (status, body) = s.request(
        TOKEN,
        json!({"filename":"a.pdf","mimeType":"application/pdf","data":STANDARD.encode(pdf(false))}),
    );
    assert_eq!(status, 200);
    assert_eq!(body["status"], "complete", "{body}");
    assert!(body["blocks"][0]["text"]
        .as_str()
        .unwrap()
        .contains("CPU worker PDF"));
    assert_eq!(body["blocks"][0]["location"]["page"], 1);
}

#[test]
#[ignore = "requires installed Poppler/Tesseract CPU tools; no downloads"]
fn blank_pdf_ocr_keeps_explicit_no_text_warning() {
    let s = Server::start(true);
    let (status,body) = s.request(TOKEN, json!({"filename":"blank.pdf","mimeType":"application/pdf","data":STANDARD.encode(pdf(true)),"ocr":true}));
    assert_eq!(status, 200);
    assert_eq!(body["status"], "unreadable", "{body}");
    assert!(body["warnings"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v.as_str().unwrap().starts_with("page_no_text:1:")));
}

#[test]
#[ignore = "requires installed Poppler/Tesseract CPU tools; no downloads"]
fn scanned_pdf_cpu_ocr_returns_derived_blocks() {
    use lopdf::{
        content::{Content, Operation},
        dictionary, Document, Stream,
    };
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("source.pdf"), pdf(false)).unwrap();
    assert!(Command::new("pdftoppm")
        .current_dir(dir.path())
        .args(["-scale-to", "1400", "-singlefile", "source.pdf", "image"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap()
        .success());
    let ppm = std::fs::read(dir.path().join("image.ppm")).unwrap();
    let mut lines = ppm.splitn(4, |b| *b == b'\n');
    assert_eq!(lines.next().unwrap(), b"P6");
    let dims: Vec<i64> = std::str::from_utf8(lines.next().unwrap())
        .unwrap()
        .split_whitespace()
        .map(|v| v.parse().unwrap())
        .collect();
    assert_eq!(lines.next().unwrap(), b"255");
    let pixels = lines.next().unwrap();
    assert_eq!(pixels.len(), (dims[0] * dims[1] * 3) as usize);
    let mut doc = Document::with_version("1.5");
    let root = doc.new_object_id();
    let image = doc.add_object(Stream::new(
        dictionary! {"Type"=>"XObject", "Subtype"=>"Image", "Width"=>dims[0],
        "Height"=>dims[1], "ColorSpace"=>"DeviceRGB", "BitsPerComponent"=>8},
        pixels.to_vec(),
    ));
    let content = Content {
        operations: vec![
            Operation::new("q", vec![]),
            Operation::new(
                "cm",
                vec![
                    600.into(),
                    0.into(),
                    0.into(),
                    800.into(),
                    0.into(),
                    0.into(),
                ],
            ),
            Operation::new("Do", vec!["Im1".into()]),
            Operation::new("Q", vec![]),
        ],
    };
    let stream = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
    let page = doc.add_object(dictionary! {"Type"=>"Page", "Parent"=>root, "Contents"=>stream});
    doc.objects.insert(root,dictionary! {"Type"=>"Pages", "Kids"=>vec![page.into()], "Count"=>1,
        "Resources"=>dictionary! {"XObject"=>dictionary! {"Im1"=>image}},"MediaBox"=>vec![0.into(),0.into(),600.into(),800.into()]}.into());
    let catalog = doc.add_object(dictionary! {"Type"=>"Catalog","Pages"=>root});
    doc.trailer.set("Root", catalog);
    doc.compress();
    let mut bytes = vec![];
    doc.save_to(&mut bytes).unwrap();
    let s = Server::start(true);
    let (_,body)=s.request(TOKEN,json!({"filename":"scan.pdf","mimeType":"application/pdf","data":STANDARD.encode(bytes),"ocr":true}));
    assert_eq!(body["status"], "partial", "{body}");
    assert!(
        body["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .contains("CPU worker PDF"),
        "{body}"
    );
    assert!(
        body["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_str().unwrap().starts_with("ocr_derived:1:")),
        "{body}"
    );
}

#[test]
#[ignore = "requires installed Poppler/Tesseract CPU tools; no downloads"]
fn request_deadline_cleans_temp_files_and_releases_worker_slot() {
    let s = Server::start_with_timeout(true, 1);
    let start = Instant::now();
    let (_, body) = s.request(TOKEN, json!({"filename":"blank.pdf","mimeType":"application/pdf","data":STANDARD.encode(pdf_pages(true, 100)),"ocr":true}));
    assert_eq!(body["status"], "unreadable", "{body}");
    assert!(
        body["warnings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v.as_str().unwrap().starts_with("parse_timeout:")),
        "{body}"
    );
    assert!(start.elapsed() < Duration::from_secs(3));
    assert_eq!(std::fs::read_dir(s.temp.path()).unwrap().count(), 0);
    assert_eq!(s.request(TOKEN, request()).1["status"], "complete");
}
