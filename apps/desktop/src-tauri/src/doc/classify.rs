//! What kind of document a file actually is.
//!
//! Classification reads bytes, never the file name. An extension is a claim the
//! person who named the file made; the magic number is what the file is. They
//! disagree often enough to matter: a `.docx` that is really a renamed PDF, a
//! `.pdf` that is really HTML, an OOXML container whose extension says `.docx`
//! but whose part names say it is a presentation.
//!
//! The extension is consulted for exactly one job, disambiguating the several
//! formats that share the ZIP magic number, and even there it loses to
//! `[Content_Types].xml` when the two disagree.

use std::io::{Read, Seek, SeekFrom};

use serde::{Deserialize, Serialize};

/// How the center pane should render a file.
///
/// This is a rendering decision, not a MIME type. Two formats collapse into one
/// variant when one viewer serves both, because a viewer per format is a viewer
/// per bug.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ViewerKind {
    /// Rendered directly by the bundled PDF viewer.
    Pdf,
    /// Rendered by the browser's own image decoder.
    Image,
    /// Has no viewer. The person is offered their own applications instead.
    Unsupported,
}

/// The document formats this application can name in user-visible copy.
///
/// `Unknown` carries the extension so the message can say ".xyz file" rather
/// than inventing a description for something it did not recognise.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind", content = "extension")]
pub enum DocumentFormat {
    Pdf,
    Png,
    Jpeg,
    Gif,
    Webp,
    Bmp,
    Svg,
    Ico,
    Avif,
    /// Decoded only by WebKit on macOS, so deliberately not previewed anywhere.
    Heic,
    /// Same story as HEIC: Safari decodes it, the other two webviews do not.
    Tiff,
    Word,
    Powerpoint,
    Excel,
    OpenDocument,
    LegacyWord,
    LegacyPowerpoint,
    LegacyExcel,
    AccessDatabase,
    Keynote,
    Numbers,
    Pages,
    Archive,
    Unknown(String),
}

impl DocumentFormat {
    /// The one place a format's viewer is decided.
    ///
    /// Word, PowerPoint and every other office format are `Unsupported` by
    /// decision, not by omission. Displaying them faithfully needs a full
    /// document layout engine, and the honest answer is to say so immediately
    /// and hand the person to an application that already has one. Formats are
    /// still identified precisely so the message can name what the file is.
    pub fn viewer_kind(&self) -> ViewerKind {
        match self {
            Self::Pdf => ViewerKind::Pdf,
            // Every webview this application runs in decodes these: WKWebView on
            // macOS, WebView2 on Windows, WebKitGTK on Linux.
            Self::Png
            | Self::Jpeg
            | Self::Gif
            | Self::Webp
            | Self::Bmp
            | Self::Svg
            | Self::Ico
            | Self::Avif => ViewerKind::Image,
            // HEIC and TIFF are absent on purpose. WebKit on macOS decodes both,
            // and the Windows and Linux webviews decode neither, so previewing
            // them would work for one person and fail for the next on the same
            // file. A capability that depends on which machine you opened the
            // repository from is worse than one that is honestly unavailable, and
            // it produces bug reports nobody can reproduce.
            _ => ViewerKind::Unsupported,
        }
    }
}

/// How many leading bytes classification is allowed to read.
///
/// Every signature this module recognises lives in the first few dozen bytes.
/// Reading a fixed small prefix keeps classification constant-time regardless of
/// whether the file is 2 KB or 2 GB.
pub const MAGIC_BYTES: usize = 64;

/// Classifies an already-open handle without disturbing the caller's position.
///
/// Taking a handle rather than a path is the point. The bytes classified are
/// then provably the bytes that will be served, because no second `open` can
/// resolve the same path to a different file in between.
pub fn classify_handle<F: Read + Seek>(
    file: &mut F,
    extension: Option<&str>,
) -> std::io::Result<DocumentFormat> {
    let resume = file.stream_position()?;
    file.seek(SeekFrom::Start(0))?;
    let mut prefix = [0_u8; MAGIC_BYTES];
    let read = read_up_to(file, &mut prefix)?;

    // A ZIP container needs its parts inspected, which needs the whole handle
    // rather than the prefix, so it is resolved before the position is restored.
    let format = if prefix[..read].starts_with(b"PK\x03\x04") {
        classify_zip_container(file, extension)?
    } else {
        classify_prefix(&prefix[..read], extension)
    };

    file.seek(SeekFrom::Start(resume))?;
    Ok(format)
}

/// `Read::read` is permitted to return fewer bytes than asked for without being
/// at end of file, so a single call cannot be treated as a full prefix.
fn read_up_to<F: Read>(file: &mut F, buffer: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buffer.len() {
        match file.read(&mut buffer[filled..]) {
            Ok(0) => break,
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(filled)
}

fn classify_prefix(prefix: &[u8], extension: Option<&str>) -> DocumentFormat {
    if prefix.starts_with(b"%PDF-") {
        return DocumentFormat::Pdf;
    }
    if prefix.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return DocumentFormat::Png;
    }
    if prefix.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return DocumentFormat::Jpeg;
    }
    if prefix.starts_with(b"GIF87a") || prefix.starts_with(b"GIF89a") {
        return DocumentFormat::Gif;
    }
    if prefix.len() >= 12 && prefix.starts_with(b"RIFF") && &prefix[8..12] == b"WEBP" {
        return DocumentFormat::Webp;
    }
    if prefix.starts_with(b"BM") {
        return DocumentFormat::Bmp;
    }
    // Icons are everywhere in a repository, and a favicon that cannot be looked
    // at is a small daily annoyance.
    if prefix.starts_with(&[0x00, 0x00, 0x01, 0x00]) {
        return DocumentFormat::Ico;
    }
    if prefix.starts_with(&[0x49, 0x49, 0x2A, 0x00])
        || prefix.starts_with(&[0x4D, 0x4D, 0x00, 0x2A])
    {
        return DocumentFormat::Tiff;
    }
    // AVIF and HEIC are both ISO base media containers. They are told apart by
    // the brand at offset 8, not by the `ftyp` box itself, so the two must be
    // read together or a photo is mistaken for a video container.
    if prefix.len() >= 12 && &prefix[4..8] == b"ftyp" {
        return match &prefix[8..12] {
            b"avif" | b"avis" => DocumentFormat::Avif,
            b"heic" | b"heix" | b"heif" | b"hevc" | b"mif1" | b"msf1" => DocumentFormat::Heic,
            _ => DocumentFormat::Unknown(extension.unwrap_or_default().to_string()),
        };
    }
    // The OLE2 compound-file header covers every pre-2007 Office format, which
    // are distinguishable only by walking internal streams. The extension is
    // enough here because the viewer decision is identical for all of them.
    if prefix.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        return match extension {
            Some("doc") => DocumentFormat::LegacyWord,
            Some("ppt") => DocumentFormat::LegacyPowerpoint,
            Some("xls") => DocumentFormat::LegacyExcel,
            _ => DocumentFormat::Unknown(extension.unwrap_or_default().to_string()),
        };
    }
    if prefix.starts_with(b"\x00\x01\x00\x00Standard Jet DB")
        || prefix.starts_with(b"\x00\x01\x00\x00Standard ACE DB")
    {
        return DocumentFormat::AccessDatabase;
    }
    if prefix.starts_with(b"\x1F\x8B") || prefix.starts_with(b"7z\xBC\xAF\x27\x1C") {
        return DocumentFormat::Archive;
    }
    // SVG is the one format with no binary signature. It is accepted only when
    // the extension also claims it, so an arbitrary XML file is not rendered as
    // an image.
    if extension == Some("svg") && looks_like_svg(prefix) {
        return DocumentFormat::Svg;
    }
    DocumentFormat::Unknown(extension.unwrap_or_default().to_string())
}

fn looks_like_svg(prefix: &[u8]) -> bool {
    let text = String::from_utf8_lossy(prefix);
    let head = text.trim_start();
    head.starts_with("<?xml") || head.starts_with("<svg")
}

/// Distinguishes the formats that all present as a ZIP archive.
///
/// OOXML, OpenDocument, iWork and a plain `.zip` share one magic number. The
/// authoritative discriminator for OOXML is the content-type declarations in
/// `[Content_Types].xml`, which name the actual document part. The extension is
/// only a fallback for when that part is absent or unreadable.
fn classify_zip_container<F: Read + Seek>(
    file: &mut F,
    extension: Option<&str>,
) -> std::io::Result<DocumentFormat> {
    if let Some(format) = classify_ooxml_content_types(file)? {
        return Ok(format);
    }
    Ok(match extension {
        Some("docx") => DocumentFormat::Word,
        Some("pptx") => DocumentFormat::Powerpoint,
        Some("xlsx") => DocumentFormat::Excel,
        Some("odt") | Some("odp") | Some("ods") => DocumentFormat::OpenDocument,
        Some("key") => DocumentFormat::Keynote,
        Some("numbers") => DocumentFormat::Numbers,
        Some("pages") => DocumentFormat::Pages,
        Some("zip") => DocumentFormat::Archive,
        _ => DocumentFormat::Unknown(extension.unwrap_or_default().to_string()),
    })
}

/// The number of leading bytes of a ZIP searched for the content-types part.
///
/// OOXML writers place `[Content_Types].xml` first by convention and the OPC
/// specification requires it to be present, so a bounded scan finds it without
/// the cost or the attack surface of decompressing an untrusted archive. A file
/// that hides it beyond this window simply falls back to the extension, which is
/// a correct-enough answer for a viewer decision.
const CONTENT_TYPES_SCAN_BYTES: usize = 8 * 1024;

fn classify_ooxml_content_types<F: Read + Seek>(
    file: &mut F,
) -> std::io::Result<Option<DocumentFormat>> {
    file.seek(SeekFrom::Start(0))?;
    let mut window = vec![0_u8; CONTENT_TYPES_SCAN_BYTES];
    let read = read_up_to(file, &mut window)?;
    let window = &window[..read];

    // The part names appear as literal bytes in the local file header even
    // though the part's own payload is deflated, so no decompression is needed
    // to learn which parts the container declares.
    let has = |needle: &[u8]| window.windows(needle.len()).any(|slice| slice == needle);

    if !has(b"[Content_Types].xml") {
        return Ok(None);
    }
    // Ordered most specific first. A presentation container also mentions
    // `word/` in rare embedded-object cases, so presentation is tested first.
    if has(b"ppt/presentation.xml") || has(b"presentationml") {
        return Ok(Some(DocumentFormat::Powerpoint));
    }
    if has(b"word/document.xml") || has(b"wordprocessingml") {
        return Ok(Some(DocumentFormat::Word));
    }
    if has(b"xl/workbook.xml") || has(b"spreadsheetml") {
        return Ok(Some(DocumentFormat::Excel));
    }
    Ok(None)
}

/// Lowercased extension, or `None` when the name has none.
pub fn extension_of(path: &std::path::Path) -> Option<String> {
    path.extension()
        .and_then(|value| value.to_str())
        .map(|value| value.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn classify(bytes: &[u8], extension: Option<&str>) -> DocumentFormat {
        let mut cursor = Cursor::new(bytes.to_vec());
        classify_handle(&mut cursor, extension).expect("classification reads a cursor")
    }

    /// The two ways a file lies about itself, which is the whole reason this
    /// module reads bytes instead of names.
    #[test]
    fn bytes_beat_a_lying_name() {
        // A PDF named `.docx` is renderable, and must not be refused for its name.
        assert_eq!(classify(b"%PDF-1.7\n", Some("docx")), DocumentFormat::Pdf);

        // The OOXML container says presentation, the name says document.
        let mut zip = b"PK\x03\x04".to_vec();
        zip.extend_from_slice(b"....[Content_Types].xml....ppt/presentation.xml....");
        assert_eq!(classify(&zip, Some("docx")), DocumentFormat::Powerpoint);

        // A plain archive shares the ZIP magic but is not a document.
        let mut plain = b"PK\x03\x04".to_vec();
        plain.extend_from_slice(b"....photos/holiday.jpg....");
        assert_eq!(classify(&plain, Some("zip")), DocumentFormat::Archive);
    }

    /// The caller hashes from this handle afterwards, so consuming its position
    /// would silently truncate the hash input.
    #[test]
    fn classification_restores_the_read_position() {
        let mut cursor = Cursor::new(b"%PDF-1.7 trailing".to_vec());
        cursor.seek(SeekFrom::Start(9)).expect("seek");
        classify_handle(&mut cursor, None).expect("classify");
        assert_eq!(cursor.stream_position().expect("position"), 9);
        assert_eq!(classify(b"", None), DocumentFormat::Unknown(String::new()));
    }
}

#[cfg(test)]
mod real_file_tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;

    /// Writes a fixture and returns its path.
    ///
    /// Fixtures are built here rather than read from a directory some other
    /// check happens to have populated. An earlier version of this module read
    /// from `/tmp` and returned early when the directory was missing, which meant
    /// it reported success on a machine where it had classified nothing at all.
    /// A test that cannot fail is worse than no test, because it occupies the
    /// place where a real one would have gone.
    fn write(dir: &std::path::Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.join(name);
        let mut file = File::create(&path).expect("write fixture");
        file.write_all(bytes).expect("write fixture bytes");
        path
    }

    /// A ZIP-shaped container carrying the part names OPC uses.
    ///
    /// The classifier searches the leading bytes for those names, so this is a
    /// faithful stand-in for the front of a real OOXML file.
    fn ooxml(parts: &[&str]) -> Vec<u8> {
        let mut bytes = b"PK\x03\x04\x14\x00\x06\x00".to_vec();
        bytes.extend_from_slice(b"[Content_Types].xml");
        for part in parts {
            bytes.extend_from_slice(b"\x00\x00");
            bytes.extend_from_slice(part.as_bytes());
        }
        bytes
    }

    fn iso_media(brand: &[u8; 4]) -> Vec<u8> {
        let mut bytes = vec![0x00, 0x00, 0x00, 0x18];
        bytes.extend_from_slice(b"ftyp");
        bytes.extend_from_slice(brand);
        bytes.extend_from_slice(&[0x00; 8]);
        bytes
    }

    /// Every format, classified from a real file on disk through the real path.
    ///
    /// The count assertion at the end is the point: it makes a fixture that fails
    /// to be written a failure rather than a silent reduction in coverage.
    #[test]
    fn every_format_classifies_from_bytes_on_disk() {
        let dir = std::env::temp_dir().join(format!(
            "exec-classify-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&dir).expect("fixture directory");

        let png = [
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D,
        ];
        let mut webp = b"RIFF\x24\x00\x00\x00WEBP".to_vec();
        webp.extend_from_slice(b"VP8 ");

        let cases: Vec<(&str, Vec<u8>, DocumentFormat, ViewerKind)> = vec![
            (
                "sample.pdf",
                b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n".to_vec(),
                DocumentFormat::Pdf,
                ViewerKind::Pdf,
            ),
            (
                "shot.png",
                png.to_vec(),
                DocumentFormat::Png,
                ViewerKind::Image,
            ),
            (
                "photo.jpg",
                vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F'],
                DocumentFormat::Jpeg,
                ViewerKind::Image,
            ),
            (
                "anim.gif",
                b"GIF89a\x01\x00\x01\x00".to_vec(),
                DocumentFormat::Gif,
                ViewerKind::Image,
            ),
            ("pic.webp", webp, DocumentFormat::Webp, ViewerKind::Image),
            (
                "old.bmp",
                b"BM\x46\x00\x00\x00\x00\x00".to_vec(),
                DocumentFormat::Bmp,
                ViewerKind::Image,
            ),
            (
                "favicon.ico",
                vec![0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x10, 0x10],
                DocumentFormat::Ico,
                ViewerKind::Image,
            ),
            (
                "logo.svg",
                b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".to_vec(),
                DocumentFormat::Svg,
                ViewerKind::Image,
            ),
            (
                "photo.avif",
                iso_media(b"avif"),
                DocumentFormat::Avif,
                ViewerKind::Image,
            ),
            // Decoded by WebKit alone, so refused everywhere for consistency.
            (
                "iphone.heic",
                iso_media(b"heic"),
                DocumentFormat::Heic,
                ViewerKind::Unsupported,
            ),
            (
                "scan.tiff",
                vec![0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00],
                DocumentFormat::Tiff,
                ViewerKind::Unsupported,
            ),
            (
                "scan2.tif",
                vec![0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08],
                DocumentFormat::Tiff,
                ViewerKind::Unsupported,
            ),
            // Shares the ISO container and the `ftyp` box with AVIF and HEIC.
            // Only the brand tells them apart, and getting this wrong would hand
            // a video to the image viewer.
            (
                "clip.mp4",
                iso_media(b"isom"),
                DocumentFormat::Unknown("mp4".into()),
                ViewerKind::Unsupported,
            ),
            (
                "report.docx",
                ooxml(&["word/document.xml"]),
                DocumentFormat::Word,
                ViewerKind::Unsupported,
            ),
            // The container's parts win over the name.
            (
                "deck-named-wrong.docx",
                ooxml(&["ppt/presentation.xml"]),
                DocumentFormat::Powerpoint,
                ViewerKind::Unsupported,
            ),
            (
                "book.xlsx",
                ooxml(&["xl/workbook.xml"]),
                DocumentFormat::Excel,
                ViewerKind::Unsupported,
            ),
            // A PDF someone renamed to `.docx` must still render.
            (
                "disguised.docx",
                b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec(),
                DocumentFormat::Pdf,
                ViewerKind::Pdf,
            ),
            (
                "legacy.doc",
                vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1],
                DocumentFormat::LegacyWord,
                ViewerKind::Unsupported,
            ),
            (
                "bundle.gz",
                vec![0x1F, 0x8B, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00],
                DocumentFormat::Archive,
                ViewerKind::Unsupported,
            ),
            (
                "notes.xyz",
                b"just some bytes that match nothing".to_vec(),
                DocumentFormat::Unknown("xyz".into()),
                ViewerKind::Unsupported,
            ),
        ];

        let mut checked = 0_usize;
        for (name, bytes, expected, viewer) in &cases {
            let path = write(&dir, name, bytes);
            let mut file = File::open(&path).expect("open fixture");
            let format = classify_handle(&mut file, extension_of(&path).as_deref())
                .expect("classify a real file");
            assert_eq!(format, *expected, "{name}");
            assert_eq!(format.viewer_kind(), *viewer, "{name}");
            checked += 1;
        }

        std::fs::remove_dir_all(&dir).ok();
        assert_eq!(checked, cases.len(), "every fixture must be classified");
        assert!(checked >= 20, "coverage must not silently shrink");
    }
}
