//! Normalize one selected collection face for CanvasKit's face-zero-only font API.
//! Directory/checksum rules: https://learn.microsoft.com/typography/opentype/spec/otff

use ttf_parser::{Face, Tag};

#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
use super::scan_phase_observation::{self as phase_work, Counter};

pub(super) const MAX_SOURCE_BYTES: usize = 64 * 1024 * 1024;
pub(super) const MAX_FACE_BYTES: usize = 8 * 1024 * 1024;
pub(super) const MAX_FACES: u32 = 256;
const MAX_TABLES: usize = 256;
const HEAD: Tag = Tag::from_bytes(b"head");
const DSIG: Tag = Tag::from_bytes(b"DSIG");

#[cfg(test)]
thread_local! {
    static CHECKSUM_INPUT_BYTES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FontError {
    Invalid,
    TooLarge,
}

struct Table<'a> {
    tag: Tag,
    bytes: &'a [u8],
}

/// Returns only the selected face, with valid standalone offsets and checksums.
/// The caller retains the source index privately and publishes faceIndex: 0.
pub(super) fn extract_face(source: &[u8], index: u32) -> Result<Vec<u8>, FontError> {
    if source.len() > MAX_SOURCE_BYTES {
        return Err(FontError::TooLarge);
    }
    let header = face_offset(source, index)?;
    let version = word(source, header)?;
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    phase_work::record(Counter::SourceParseCalls, 1);
    let face = Face::parse(source, index).map_err(|_| FontError::Invalid)?;
    let raw = face.raw_face();
    if usize::from(raw.table_records.len()) > MAX_TABLES {
        return Err(FontError::TooLarge);
    }
    let mut tables = Vec::with_capacity(usize::from(raw.table_records.len()));
    for record in raw.table_records {
        if record.tag == DSIG {
            // Repacking invalidates the source signature; never publish a stale one.
            continue;
        }
        let start = usize::try_from(record.offset).map_err(|_| FontError::Invalid)?;
        let end = start
            .checked_add(usize::try_from(record.length).map_err(|_| FontError::Invalid)?)
            .ok_or(FontError::Invalid)?;
        let bytes = source.get(start..end).ok_or(FontError::Invalid)?;
        tables.push(Table {
            tag: record.tag,
            bytes,
        });
    }
    tables.sort_unstable_by_key(|table| table.tag);
    if tables.is_empty() || tables.windows(2).any(|pair| pair[0].tag == pair[1].tag) {
        return Err(FontError::Invalid);
    }
    let mut length = 12 + tables.len() * 16;
    for table in &tables {
        length = length
            .checked_add(aligned(table.bytes.len())?)
            .ok_or(FontError::TooLarge)?;
        if length > MAX_FACE_BYTES {
            return Err(FontError::TooLarge);
        }
    }
    let mut output = vec![0; length];
    output[..4].copy_from_slice(&version.to_be_bytes());
    let count = u16::try_from(tables.len()).map_err(|_| FontError::TooLarge)?;
    let power = 1u16 << (15 - count.leading_zeros());
    output[4..6].copy_from_slice(&count.to_be_bytes());
    output[6..8].copy_from_slice(&(power * 16).to_be_bytes());
    output[8..10].copy_from_slice(&(15u16 - count.leading_zeros() as u16).to_be_bytes());
    output[10..12].copy_from_slice(&(count * 16 - power * 16).to_be_bytes());
    let mut offset = 12 + tables.len() * 16;
    let mut head_adjustment = None;
    let mut table_checksum_sum = 0u32;
    for (index, table) in tables.iter().enumerate() {
        let end = offset + table.bytes.len();
        output[offset..end].copy_from_slice(table.bytes);
        if table.tag == HEAD {
            if table.bytes.len() < 54 {
                return Err(FontError::Invalid);
            }
            output[offset + 8..offset + 12].fill(0);
            head_adjustment = Some(offset + 8);
        }
        let record = 12 + index * 16;
        let checksum = checksum(&output[offset..end]);
        table_checksum_sum = table_checksum_sum.wrapping_add(checksum);
        output[record..record + 4].copy_from_slice(&table.tag.to_bytes());
        output[record + 4..record + 8].copy_from_slice(&checksum.to_be_bytes());
        output[record + 8..record + 12].copy_from_slice(&(offset as u32).to_be_bytes());
        output[record + 12..record + 16].copy_from_slice(&(table.bytes.len() as u32).to_be_bytes());
        offset += aligned(table.bytes.len())?;
    }
    let head = head_adjustment.ok_or(FontError::Invalid)?;
    // Four-byte-aligned tables have zero padding, so their existing sums compose.
    let directory_checksum = checksum(&output[..12 + tables.len() * 16]);
    let adjustment =
        0xB1B0_AFBAu32.wrapping_sub(directory_checksum.wrapping_add(table_checksum_sum));
    output[head..head + 4].copy_from_slice(&adjustment.to_be_bytes());
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    phase_work::record(Counter::NormalizedOutputParseCalls, 1);
    Face::parse(&output, 0).map_err(|_| FontError::Invalid)?;
    Ok(output)
}

fn face_offset(source: &[u8], index: u32) -> Result<usize, FontError> {
    if word(source, 0)? != u32::from_be_bytes(*b"ttcf") {
        return if index == 0 {
            Ok(0)
        } else {
            Err(FontError::Invalid)
        };
    }
    if !matches!(word(source, 4)?, 0x0001_0000 | 0x0002_0000) {
        return Err(FontError::Invalid);
    }
    let count = word(source, 8)?;
    if count > MAX_FACES {
        return Err(FontError::TooLarge);
    }
    if index >= count {
        return Err(FontError::Invalid);
    }
    usize::try_from(word(source, 12 + index as usize * 4)?).map_err(|_| FontError::Invalid)
}

fn word(bytes: &[u8], offset: usize) -> Result<u32, FontError> {
    let end = offset.checked_add(4).ok_or(FontError::Invalid)?;
    let bytes = bytes.get(offset..end).ok_or(FontError::Invalid)?;
    Ok(u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn aligned(length: usize) -> Result<usize, FontError> {
    length
        .checked_add(3)
        .map(|value| value & !3)
        .ok_or(FontError::TooLarge)
}

fn checksum(bytes: &[u8]) -> u32 {
    #[cfg(test)]
    CHECKSUM_INPUT_BYTES.with(|total| total.set(total.get() + bytes.len()));
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    phase_work::record(Counter::ChecksumBytes, bytes.len() as u64);
    bytes.chunks(4).fold(0u32, |sum, chunk| {
        let mut word = [0; 4];
        word[..chunk.len()].copy_from_slice(chunk);
        sum.wrapping_add(u32::from_be_bytes(word))
    })
}

#[cfg(test)]
#[path = "sfnt_tests.rs"]
mod tests;
