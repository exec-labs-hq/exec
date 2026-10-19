//! Protocol size and concurrency bounds.

/// Maximum byte size of a single length-delimited protocol frame (4 MiB).
pub const MAX_FRAME_BYTES: u32 = 4 * 1024 * 1024;

/// Maximum number of events allowed in a single ingest batch.
pub const MAX_BATCH_EVENTS: usize = 256;

/// Maximum length of string fields (e.g. search query, candidate body) (64 KiB).
pub const MAX_STRING_BYTES: usize = 64 * 1024;

/// Maximum number of search results returned to an agent or caller.
pub const MAX_SEARCH_RESULTS: usize = 20;

/// Maximum byte size of a formatted search response (32 KiB).
pub const MAX_SEARCH_RESPONSE_BYTES: usize = 32 * 1024;

/// Default request deadline for admin/query socket operations (10 seconds).
pub const DEFAULT_REQUEST_DEADLINE_MS: u64 = 10_000;

/// Fast timeout for hook ingest socket operations (3 seconds).
pub const INGEST_TIMEOUT_MS: u64 = 3_000;

/// Directory soft quota warning threshold (2 GiB).
pub const SOFT_QUOTA_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Directory hard quota pause threshold (5 GiB).
pub const HARD_QUOTA_BYTES: u64 = 5 * 1024 * 1024 * 1024;

/// Most chats whose processing state one request may ask about.
pub const MAX_CHAT_PROCESSING_IDS: usize = 100;
