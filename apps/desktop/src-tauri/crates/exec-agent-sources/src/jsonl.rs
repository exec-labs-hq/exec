//! Bounded, resumable reading of JSON Lines session files.
//!
//! Every adapter that reads an append-only `.jsonl` log goes through
//! [`for_each_json_line`], so size limits, partial last lines and resume offsets are
//! handled once instead of in each parser.

use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::Value;

use crate::contracts::SourceError;
use crate::limits::{
    check_file_size, read_bounded_line, MAX_JSONL_LINE_BYTES, MAX_SOURCE_FILE_BYTES,
};

/// Calls `on_record(line_offset, record)` for every complete JSON line at or after
/// `start_offset` and returns the offset to resume from.
///
/// - `line_offset` is the byte offset the line starts at, which is stable across scans
///   and so safe to build an event key from when a record has no id of its own.
/// - Blank lines, lines that are not JSON and lines over [`MAX_JSONL_LINE_BYTES`] are
///   skipped. The returned offset moves past all of them, so they are not read again.
/// - A last line with no trailing newline is still being written. It is left unread and
///   the returned offset stops before it.
pub fn for_each_json_line<F>(
    path: &Path,
    start_offset: u64,
    on_record: F,
) -> Result<u64, SourceError>
where
    F: FnMut(u64, &Value),
{
    let mut file = File::open(path)?;
    check_file_size(&file, MAX_SOURCE_FILE_BYTES, path)?;
    file.seek(SeekFrom::Start(start_offset))?;
    read_json_lines(BufReader::new(file), start_offset, on_record)
}

/// The same loop over any buffered reader already positioned at `start_offset`, so
/// compressed or in-memory sources share one implementation and need not be seekable.
pub fn read_json_lines<R, F>(
    reader: R,
    start_offset: u64,
    mut on_record: F,
) -> Result<u64, SourceError>
where
    R: BufRead,
    F: FnMut(u64, &Value),
{
    let mut reader = Counted {
        inner: reader,
        consumed: 0,
    };
    let mut resume = start_offset;
    let mut line = String::new();
    loop {
        let line_offset = start_offset + reader.consumed;
        match read_bounded_line(&mut reader, &mut line, MAX_JSONL_LINE_BYTES) {
            Ok(0) => break,
            Ok(_) => {
                if !line.ends_with('\n') {
                    break;
                }
                resume = start_offset + reader.consumed;
                if let Ok(value) = serde_json::from_str::<Value>(line.trim()) {
                    on_record(line_offset, &value);
                }
            }
            Err(SourceError::LineTooLarge(..)) => resume = start_offset + reader.consumed,
            Err(other) => return Err(other),
        }
    }
    Ok(resume)
}

/// Counts the bytes a reader has handed out, which is the only position a stream that
/// cannot seek (such as a decompressor) can report.
struct Counted<R> {
    inner: R,
    consumed: u64,
}

impl<R: Read> Read for Counted<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buf)?;
        self.consumed += read as u64;
        Ok(read)
    }
}

impl<R: BufRead> BufRead for Counted<R> {
    fn fill_buf(&mut self) -> io::Result<&[u8]> {
        self.inner.fill_buf()
    }

    fn consume(&mut self, amount: usize) {
        self.consumed += amount as u64;
        self.inner.consume(amount);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::NamedTempFile;

    fn file_with(content: &str) -> NamedTempFile {
        let mut file = NamedTempFile::new().unwrap();
        write!(file, "{content}").unwrap();
        file
    }

    fn collect(path: &Path, from: u64) -> (Vec<(u64, Value)>, u64) {
        let mut seen = Vec::new();
        let resume = for_each_json_line(path, from, |offset, value| {
            seen.push((offset, value.clone()));
        })
        .unwrap();
        (seen, resume)
    }

    #[test]
    fn reads_every_complete_line_with_its_start_offset() {
        let file = file_with("{\"a\":1}\n{\"a\":2}\n");
        let (seen, resume) = collect(file.path(), 0);
        assert_eq!(seen.iter().map(|(o, _)| *o).collect::<Vec<_>>(), vec![0, 8]);
        assert_eq!(seen[1].1["a"], 2);
        assert_eq!(resume, 16);
    }

    #[test]
    fn leaves_a_line_still_being_written_for_the_next_scan() {
        let mut file = file_with("{\"a\":1}\n{\"a\":");
        let (seen, resume) = collect(file.path(), 0);
        assert_eq!(seen.len(), 1);
        assert_eq!(resume, 8, "resume stops before the unfinished line");

        writeln!(file, "2}}").unwrap();
        let (seen, resume) = collect(file.path(), resume);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].0, 8, "offsets stay the same when a scan resumes");
        assert_eq!(seen[0].1["a"], 2);
        assert_eq!(resume, 16);
    }

    #[test]
    fn skips_blank_and_invalid_lines_and_moves_past_them() {
        let file = file_with("\nnot json\n{\"a\":1}\n");
        let (seen, resume) = collect(file.path(), 0);
        assert_eq!(seen.len(), 1);
        assert_eq!(resume, 18);
    }

    #[test]
    fn works_on_a_stream_that_cannot_seek() {
        struct NoSeek<'a>(&'a [u8]);
        impl Read for NoSeek<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                self.0.read(buf)
            }
        }
        let data = b"{\"a\":1}\n{\"a\":2}\n{\"a\":".as_slice();
        let mut values = Vec::new();
        let resume = read_json_lines(BufReader::new(NoSeek(data)), 100, |offset, v| {
            values.push((offset, v["a"].clone()))
        })
        .unwrap();
        assert_eq!(values, vec![(100, Value::from(1)), (108, Value::from(2))]);
        assert_eq!(resume, 116);
    }

    #[test]
    fn skips_an_oversized_line_and_still_advances_past_it() {
        let huge = "x".repeat(MAX_JSONL_LINE_BYTES + 10);
        let content = format!("{{\"a\":1}}\n{{\"big\":\"{huge}\"}}\n{{\"a\":3}}\n");
        let file = file_with(&content);
        let (seen, resume) = collect(file.path(), 0);
        assert_eq!(
            seen.iter().map(|(_, v)| v["a"].clone()).collect::<Vec<_>>(),
            vec![1, 3]
        );
        assert_eq!(
            resume,
            content.len() as u64,
            "the skipped line is not re-read next time"
        );
    }
}
