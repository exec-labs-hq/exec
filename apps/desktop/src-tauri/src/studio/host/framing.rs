//! Read one bounded UTF-8 JSON line without an unbounded read_until allocation.
use std::io::{self, BufRead, Read};

use serde_json::Value;

pub(super) const MAX_LINE_BYTES: usize = 4 * 1024 * 1024;

pub(super) fn read_frame(reader: &mut impl BufRead) -> io::Result<Option<Value>> {
    let mut line = Vec::with_capacity(8192);
    let count = reader
        .take((MAX_LINE_BYTES + 1) as u64)
        .read_until(b'\n', &mut line)?;
    if count == 0 {
        return Ok(None);
    }
    if count > MAX_LINE_BYTES || line.last() != Some(&b'\n') {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Canvas frame exceeds its boundary",
        ));
    }
    serde_json::from_slice(&line)
        .map(Some)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Canvas frame is invalid"))
}
