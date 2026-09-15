use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use crate::reliability::ServiceError;

use super::{
    fs_error, inspect_file, FileChunk, FileContents, FileMode, FileSearchMatch, FileSearchPage,
};

const MAX_CHUNK_BYTES: usize = 1024 * 1024;

pub fn read_file_contents(canonical: &Path) -> Result<FileContents, ServiceError> {
    let metadata = inspect_file(canonical)?;
    if metadata.mode != FileMode::Editable {
        return Err(ServiceError::new(
            if metadata.mode == FileMode::Binary {
                "unsupported_file"
            } else {
                "file_too_large"
            },
            if metadata.mode == FileMode::Binary {
                "This is a binary file."
            } else {
                "This file requires the large-file viewer."
            },
            false,
        ));
    }
    let bytes =
        std::fs::read(canonical).map_err(|_| fs_error("The repository file could not be read."))?;
    let content = String::from_utf8(bytes)
        .map_err(|_| ServiceError::new("unsupported_file", "This is a binary file.", false))?;
    Ok(FileContents {
        content,
        language: super::language_for_path(canonical).into(),
        read_only: false,
    })
}

pub fn read_file_range_contents(
    canonical: &Path,
    offset: u64,
    max_bytes: usize,
) -> Result<FileChunk, ServiceError> {
    let metadata = inspect_file(canonical)?;
    if metadata.mode != FileMode::LargeReadonly {
        return Err(ServiceError::new(
            "unsupported_file",
            "This file does not support chunked text reading.",
            false,
        ));
    }
    let requested_start = offset.min(metadata.size);
    let requested = max_bytes.clamp(1, MAX_CHUNK_BYTES);
    let raw_start = requested_start.saturating_sub(3);
    let mut file = std::fs::File::open(canonical)
        .map_err(|_| fs_error("The repository file could not be opened."))?;
    file.seek(SeekFrom::Start(raw_start))
        .map_err(|_| fs_error("The repository file could not be read."))?;
    let available = (metadata.size - raw_start) as usize;
    let mut bytes = vec![0_u8; (requested + 7).min(available)];
    let count = file
        .read(&mut bytes)
        .map_err(|_| fs_error("The repository file could not be read."))?;
    bytes.truncate(count);
    let mut skip = (requested_start - raw_start) as usize;
    while skip < bytes.len() && (bytes[skip] & 0b1100_0000) == 0b1000_0000 {
        skip += 1;
    }
    let actual_start = raw_start + skip as u64;
    let mut text_bytes = bytes[skip..].to_vec();
    if text_bytes.len() > requested {
        text_bytes.truncate(requested);
    }
    loop {
        match std::str::from_utf8(&text_bytes) {
            Ok(_) => break,
            Err(error) if error.error_len().is_none() => text_bytes.truncate(error.valid_up_to()),
            Err(_) => {
                return Err(ServiceError::new(
                    "unsupported_file",
                    "This file is not valid UTF-8 text.",
                    false,
                ))
            }
        }
    }
    let content = String::from_utf8(text_bytes).map_err(|_| ServiceError::internal())?;
    let next_offset = actual_start + content.len() as u64;
    Ok(FileChunk {
        offset: actual_start,
        next_offset,
        content,
        eof: next_offset >= metadata.size,
    })
}

pub fn search_large_file_contents(
    canonical: &Path,
    query: &str,
    cursor: u64,
    limit: usize,
) -> Result<FileSearchPage, ServiceError> {
    let metadata = inspect_file(canonical)?;
    if metadata.mode != FileMode::LargeReadonly {
        return Err(ServiceError::new(
            "unsupported_file",
            "This file does not support large-file search.",
            false,
        ));
    }
    let needle = query.as_bytes();
    let page_limit = limit.clamp(1, 100);
    let mut file = std::fs::File::open(canonical)
        .map_err(|_| fs_error("The repository file could not be opened."))?;
    let start = cursor.min(metadata.size);
    file.seek(SeekFrom::Start(start))
        .map_err(|_| fs_error("The repository file could not be searched."))?;
    let mut buffer = vec![0_u8; 256 * 1024];
    let mut carry = Vec::new();
    let mut absolute = start;
    let mut matches = Vec::new();
    while matches.len() < page_limit {
        let count = file
            .read(&mut buffer)
            .map_err(|_| fs_error("The repository file could not be searched."))?;
        if count == 0 {
            break;
        }
        let carry_len = carry.len();
        carry.extend_from_slice(&buffer[..count]);
        for (index, window) in carry.windows(needle.len()).enumerate() {
            if window == needle {
                let match_offset = absolute.saturating_sub(carry_len as u64) + index as u64;
                let from = index.saturating_sub(80);
                let to = (index + needle.len() + 80).min(carry.len());
                matches.push(FileSearchMatch {
                    offset: match_offset,
                    preview: String::from_utf8_lossy(&carry[from..to]).replace(['\n', '\r'], " "),
                });
                if matches.len() >= page_limit {
                    break;
                }
            }
        }
        absolute += count as u64;
        let overlap = needle.len().saturating_sub(1).min(carry.len());
        carry = carry[carry.len() - overlap..].to_vec();
    }
    Ok(FileSearchPage {
        matches,
        next_cursor: (absolute < metadata.size).then_some(absolute),
    })
}
