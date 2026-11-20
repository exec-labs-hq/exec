//! Labeled JPEG contact sheet builder (`1..=6` PNG frames, `<= 480 KiB` raw / `<= 640 KiB` base64).

#[path = "contact_sheet_ffi.rs"]
mod ffi;
#[path = "contact_sheet_font.rs"]
mod font;

use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::PathBuf;

pub const MAX_CONTACT_SHEET_JPEG_BYTES: usize = 480 * 1024;
pub const MAX_CONTACT_SHEET_FRAMES: usize = 6;
pub(super) const MAX_FRAME_PNG_BYTES: usize = 32 * 1024 * 1024;
pub(super) const MAX_FRAME_SIDE: usize = 8192;
pub(super) const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Clone, Debug)]
pub struct LabeledFrame {
    pub png_bytes: Vec<u8>,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContactSheet {
    pub jpeg_bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub columns: u32,
    pub rows: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContactSheetError {
    EmptyOrTooManyFrames(usize),
    InvalidPng(String),
    EncodeFailed,
    BudgetExceeded { max_bytes: usize },
}

pub fn build_contact_sheet(
    frames: &[LabeledFrame],
    max_jpeg_bytes: usize,
) -> Result<ContactSheet, ContactSheetError> {
    if frames.is_empty() || frames.len() > MAX_CONTACT_SHEET_FRAMES {
        return Err(ContactSheetError::EmptyOrTooManyFrames(frames.len()));
    }
    if max_jpeg_bytes < 256 {
        return Err(ContactSheetError::BudgetExceeded {
            max_bytes: max_jpeg_bytes,
        });
    }
    let decoded: Vec<_> = frames
        .iter()
        .map(|f| ffi::decode_png(&f.png_bytes))
        .collect::<Result<_, _>>()?;
    let (cols, rows) = match frames.len() {
        1 => (1usize, 1usize),
        2 => (2, 1),
        3 | 4 => (2, 2),
        _ => (3, 2),
    };
    let (_, fw, fh) = decoded[0];
    let base_w = fw.clamp(64, 640);
    let base_h = ((base_w as f64 * fh as f64 / fw as f64).round() as usize).clamp(36, 640);

    for scale in [1.0, 0.75, 0.55, 0.4, 0.28, 0.18, 0.12] {
        let cw = ((base_w as f64 * scale).round() as usize).max(40);
        let ch = ((base_h as f64 * scale).round() as usize).max(28);
        let pad = if cw >= 200 { 6usize } else { 2usize };
        let (grid_w, grid_h) = (cols * cw + (cols + 1) * pad, rows * ch + (rows + 1) * pad);
        let layout = ffi::GridLayout {
            cols,
            cw,
            ch,
            pad,
            grid_w,
            grid_h,
        };
        let grid_img = ffi::render_grid_cgimage(&decoded, frames, &layout)?;
        for quality in [0.82, 0.68, 0.52, 0.36, 0.22] {
            if let Some(jpeg_bytes) = ffi::encode_jpeg(grid_img.0, quality) {
                if jpeg_bytes.len() <= max_jpeg_bytes {
                    return Ok(ContactSheet {
                        jpeg_bytes,
                        width: grid_w as u32,
                        height: grid_h as u32,
                        columns: cols as u32,
                        rows: rows as u32,
                    });
                }
            }
        }
    }
    Err(ContactSheetError::BudgetExceeded {
        max_bytes: max_jpeg_bytes,
    })
}

pub fn build_contact_sheet_from_paths(
    frames: &[(PathBuf, String)],
    max_jpeg_bytes: usize,
) -> Result<ContactSheet, ContactSheetError> {
    if frames.is_empty() || frames.len() > MAX_CONTACT_SHEET_FRAMES {
        return Err(ContactSheetError::EmptyOrTooManyFrames(frames.len()));
    }
    let mut loaded = Vec::with_capacity(frames.len());
    for (path, label) in frames {
        let meta =
            fs::symlink_metadata(path).map_err(|e| ContactSheetError::InvalidPng(e.to_string()))?;
        if !meta.is_file()
            || meta.file_type().is_symlink()
            || meta.len() > MAX_FRAME_PNG_BYTES as u64
        {
            return Err(ContactSheetError::InvalidPng("unreadable frame PNG".into()));
        }
        let mut opts = OpenOptions::new();
        opts.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
        }
        let file = opts
            .open(path)
            .map_err(|e| ContactSheetError::InvalidPng(e.to_string()))?;
        let mut png_bytes = Vec::with_capacity((meta.len() as usize).min(256 * 1024));
        file.take(MAX_FRAME_PNG_BYTES as u64 + 1)
            .read_to_end(&mut png_bytes)
            .map_err(|e| ContactSheetError::InvalidPng(e.to_string()))?;
        loaded.push(LabeledFrame {
            png_bytes,
            label: label.clone(),
        });
    }
    build_contact_sheet(&loaded, max_jpeg_bytes)
}
