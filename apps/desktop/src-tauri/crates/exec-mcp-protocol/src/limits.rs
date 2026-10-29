//! Every bound the MCP layer enforces, in one place.

use std::time::Duration;

/// The largest single JSON-RPC message accepted or produced, in bytes.
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;
/// The largest serialized tool result returned to an agent, in bytes.
pub const MAX_RESULT_BYTES: usize = 256 * 1024;
/// The largest image a tool result carries, in base64 characters (480 KiB of
/// image bytes). Images are counted apart from text: a model reads them by
/// their pixels, not their encoded size.
pub const MAX_IMAGE_BYTES: usize = 640 * 1024;
// A result's text and image, plus its JSON-RPC envelope, fit one message.
const _: () = assert!(MAX_RESULT_BYTES + MAX_IMAGE_BYTES + 64 * 1024 <= MAX_MESSAGE_BYTES);
/// Agent sessions the hub serves at once.
pub const MAX_SESSIONS: usize = 256;
/// Parked calls (an agent waiting for a message) the hub holds at once across all
/// sessions. They count apart from `MAX_IN_FLIGHT_TOTAL`, so waiting agents never
/// take a slot a browser, Canvas, or Loop tool needs.
pub const MAX_PARKED_TOTAL: usize = 256;
/// Parked calls one session may hold at once.
pub const MAX_PARKED_PER_SESSION: usize = 1;
/// Tool calls one session may have in flight at once.
pub const MAX_IN_FLIGHT_PER_SESSION: usize = 8;
/// Tool calls the hub runs at once across all sessions.
pub const MAX_IN_FLIGHT_TOTAL: usize = 64;
/// A tool's deadline when its descriptor names none.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(15);
/// The longest deadline a descriptor may name.
pub const MAX_TIMEOUT: Duration = Duration::from_secs(120);
/// How long either side waits for the other's hello.
pub const HELLO_TIMEOUT: Duration = Duration::from_secs(2);
/// How long a write to a peer may block before the peer is dropped.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
