use std::io::{self, Write};

use exec_domain::reliability::ServiceError;
use serde::Serialize;
use serde_json::Value;

use super::{
    exchange_marker::{MAX_BYTES, MAX_FRAME},
    host::errors,
};

#[derive(Serialize)]
struct Request<'a> {
    t: &'static str,
    id: u64,
    op: &'a str,
    args: &'a Value,
    #[serde(rename = "deadlineMs")]
    deadline_ms: u64,
}

struct Count {
    bytes: usize,
    limit: usize,
    overflow: bool,
}
impl Write for Count {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let next = self.bytes.checked_add(bytes.len());
        if next.is_none_or(|next| next > self.limit) {
            self.overflow = true;
            return Err(io::Error::from(io::ErrorKind::FileTooLarge));
        }
        self.bytes = next.unwrap_or(self.limit);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct Bytes {
    counter: Count,
    value: Vec<u8>,
}
impl Write for Bytes {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.counter.write(bytes)?;
        self.value.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn frame_bytes(
    id: u64,
    operation: &str,
    value: &Value,
    deadline_ms: u64,
) -> Result<usize, ServiceError> {
    // Count the newline too. Oversized frames stop at the first exceeding chunk.
    let mut counter = Count {
        bytes: 1,
        limit: MAX_FRAME,
        overflow: false,
    };
    let request = Request {
        t: "req",
        id,
        op: operation,
        args: value,
        deadline_ms,
    };
    match serde_json::to_writer(&mut counter, &request) {
        Ok(()) => Ok(counter.bytes),
        Err(_) if counter.overflow => Ok(MAX_FRAME + 1),
        Err(_) => Err(errors::invalid()),
    }
}

pub(super) fn bytes(value: &Value) -> Result<Vec<u8>, ServiceError> {
    let mut output = Bytes {
        counter: Count {
            bytes: 0,
            limit: MAX_BYTES,
            overflow: false,
        },
        value: Vec::new(),
    };
    match serde_json::to_writer(&mut output, value) {
        Ok(()) => Ok(output.value),
        Err(_) if output.counter.overflow => Err(errors::too_large()),
        Err(_) => Err(errors::invalid()),
    }
}
