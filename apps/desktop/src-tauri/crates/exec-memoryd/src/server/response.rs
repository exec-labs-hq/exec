//! Serialize within the frame budget and return an explicit error on overflow.
use exec_memory_protocol::{MemoryProtocolError, MemoryResponse, MAX_FRAME_BYTES};
use std::io::{self, Write};

#[derive(Default)]
struct FrameBuffer {
    bytes: Vec<u8>,
    overflow: bool,
}
impl Write for FrameBuffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > (MAX_FRAME_BYTES as usize).saturating_sub(self.bytes.len()) {
            self.overflow = true;
            return Err(io::Error::other(
                "Memory response exceeded its frame budget",
            ));
        }
        self.bytes.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

pub(super) fn frame(mut response: MemoryResponse) -> Option<Vec<u8>> {
    let mut buffer = FrameBuffer::default();
    if serde_json::to_writer(&mut buffer, &response).is_ok() {
        return Some(buffer.bytes);
    }
    response.result = Err(if buffer.overflow {
        MemoryProtocolError::FrameTooLarge(
            "The full memory result exceeds the response limit. Request one lane or fewer results."
                .into(),
        )
    } else {
        MemoryProtocolError::Internal("Unable to format the memory result".into())
    });
    // Release the original allocation before encoding the small error frame.
    drop(buffer);
    let mut fallback = FrameBuffer::default();
    serde_json::to_writer(&mut fallback, &response).ok()?;
    Some(fallback.bytes)
}
