//! Parsing and file scan bounds for agent sources.

use std::fs::File;
use std::io::BufRead;
use std::path::Path;

use crate::contracts::SourceError;

/// Maximum size of a single source file to scan (128 MiB).
pub const MAX_SOURCE_FILE_BYTES: u64 = 128 * 1024 * 1024;

/// Maximum line length when reading JSONL records (1 MiB).
pub const MAX_JSONL_LINE_BYTES: usize = 1024 * 1024;

/// Maximum batch of events to yield during a single scan cycle.
pub const MAX_SCAN_BATCH_SIZE: usize = 200;

/// Maximum depth of subdirectory traversal when discovering session files.
pub const MAX_DIR_TRAVERSAL_DEPTH: usize = 5;

/// Scan time slice allocated to one source before yielding to cooperative scheduler.
pub const SCAN_TIMESLICE_MS: u64 = 150;

/// Normalizes a timestamp to epoch milliseconds.
/// If `raw` is in epoch seconds (e.g. < 100_000_000_000), converts to milliseconds.
/// If `raw` is already in milliseconds, preserves it.
pub fn normalize_epoch_ms(raw: i64) -> i64 {
    if raw > 0 && raw < 100_000_000_000 {
        raw * 1000
    } else {
        raw
    }
}

/// Validates that a file does not exceed the allowed byte ceiling before parsing.
pub fn check_file_size(file: &File, max_bytes: u64, path: &Path) -> Result<u64, SourceError> {
    let size = file.metadata()?.len();
    if size > max_bytes {
        return Err(SourceError::FileTooLarge(
            max_bytes,
            path.display().to_string(),
        ));
    }
    Ok(size)
}

/// Reads a line from a `BufRead` stream up to `max_bytes` without unbounded memory allocation.
///
/// If a line exceeds `max_bytes`, the excess bytes up to the newline are drained without
/// allocating, the reader is positioned at the start of the next line, and
/// `Err(SourceError::LineTooLarge)` is returned.
pub fn read_bounded_line<R: BufRead>(
    reader: &mut R,
    line_buf: &mut String,
    max_bytes: usize,
) -> Result<usize, SourceError> {
    line_buf.clear();
    let mut total_bytes_read = 0;

    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(total_bytes_read);
        }

        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let chunk_len = pos + 1;
            if total_bytes_read + chunk_len > max_bytes {
                reader.consume(chunk_len);
                return Err(SourceError::LineTooLarge(
                    max_bytes,
                    format!("Line exceeds limit of {max_bytes} bytes"),
                ));
            }

            let s = String::from_utf8_lossy(&available[..chunk_len]);
            line_buf.push_str(&s);
            reader.consume(chunk_len);
            total_bytes_read += chunk_len;
            return Ok(total_bytes_read);
        } else {
            let chunk_len = available.len();
            if total_bytes_read + chunk_len > max_bytes {
                reader.consume(chunk_len);
                drain_to_newline(reader)?;
                return Err(SourceError::LineTooLarge(
                    max_bytes,
                    format!("Line exceeds limit of {max_bytes} bytes"),
                ));
            }

            let s = String::from_utf8_lossy(available);
            line_buf.push_str(&s);
            reader.consume(chunk_len);
            total_bytes_read += chunk_len;
        }
    }
}

fn drain_to_newline<R: BufRead>(reader: &mut R) -> Result<(), std::io::Error> {
    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            return Ok(());
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            reader.consume(pos + 1);
            return Ok(());
        }
        let len = available.len();
        reader.consume(len);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn test_read_bounded_line_normal() {
        let data = "line 1\nline 2\nline 3";
        let mut cursor = Cursor::new(data.as_bytes());
        let mut buf = String::new();

        let n1 = read_bounded_line(&mut cursor, &mut buf, 100).unwrap();
        assert_eq!(buf, "line 1\n");
        assert_eq!(n1, 7);

        let n2 = read_bounded_line(&mut cursor, &mut buf, 100).unwrap();
        assert_eq!(buf, "line 2\n");
        assert_eq!(n2, 7);

        let n3 = read_bounded_line(&mut cursor, &mut buf, 100).unwrap();
        assert_eq!(buf, "line 3");
        assert_eq!(n3, 6);

        let n4 = read_bounded_line(&mut cursor, &mut buf, 100).unwrap();
        assert_eq!(buf, "");
        assert_eq!(n4, 0);
    }

    #[test]
    fn test_read_bounded_line_oversized() {
        // First line exceeds 10 bytes, second line is normal
        let data = "this is a very long line exceeding limit\nshort line\n";
        let mut cursor = Cursor::new(data.as_bytes());
        let mut buf = String::new();

        let res1 = read_bounded_line(&mut cursor, &mut buf, 10);
        assert!(matches!(res1, Err(SourceError::LineTooLarge(10, _))));

        // Next line should be read normally because drain_to_newline recovered to next line!
        let res2 = read_bounded_line(&mut cursor, &mut buf, 100);
        assert!(res2.is_ok());
        assert_eq!(buf, "short line\n");
    }
}
