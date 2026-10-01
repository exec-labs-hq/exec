//! Every number that decides what the classifier's answers mean.
//!
//! They are starting points, tuned later from stored scores and review outcomes.
//! Keep them here and nowhere else.

/// A draft is refused when the classifier says it contains sensitive data at or above this.
pub const SENSITIVE_BLOCK: f64 = 0.50;
/// The top match against an ACTIVE memory must reach this probability to count as a match.
pub const MATCH_ACTIVE_MIN: f64 = 0.75;
/// And beat the second best label by at least this margin, otherwise it is ambiguous.
pub const MATCH_MARGIN_MIN: f64 = 0.25;
/// A match against an ARCHIVED memory blocks at this lower bar: wrongly blocking is
/// recoverable, re-adding something the person archived is not.
pub const MATCH_ARCHIVED_MIN: f64 = 0.55;
/// The relation label must reach this probability to be trusted.
pub const RELATION_MIN: f64 = 0.60;
/// A chat passes triage when `reusable * evidence` reaches this. A product, never a mean.
pub const TRIAGE_REUSABLE_TIMES_EVIDENCE_MIN: f64 = 0.50;
/// A chat is dropped when its sensitive probability reaches this.
pub const TRIAGE_SENSITIVE_MAX: f64 = 0.30;
/// Similar memories shown to the classifier or the agent.
pub const SUSPECTS_MAX: usize = 30;
/// Events tagged per classifier call (the gateway allows 16 questions).
pub const EVENTS_PER_CALL: usize = 16;
/// Events kept from the start of a long chat.
pub const PROJECTION_HEAD: usize = 40;
/// Events kept from the end of a long chat.
pub const PROJECTION_TAIL: usize = 40;

/// A search candidate is kept when the classifier rates it at least this relevant.
pub const SEARCH_RELEVANT_MIN: f64 = 0.50;
/// Candidates sent to the search rerank in one call.
pub const SEARCH_RERANK_MAX_CANDIDATES: usize = 16;
/// The rerank runs when the top scores are within this spread of each other.
pub const SEARCH_RERANK_CLOSE_SPREAD: f64 = 0.15;
/// The rerank gives up after this and returns plain BM25 results.
pub const SEARCH_RERANK_TIMEOUT_MS: u64 = 2500;
/// Search reranks per local day, inside the classifier cap.
pub const SEARCH_DAILY_SUBCAP: u32 = 150;
/// Classifier calls per local day. Not a setting.
pub const CLASSIFIER_DAILY_CAP: u32 = 300;

/// Free filter points a chat needs to be queued.
pub const MIN_POINTS: i64 = 2;
/// Active curation jobs at most.
pub const ACTIVE_CAP: usize = 50;
/// A chat with a completion signal is processed after this many quiet seconds.
pub const QUIET_AFTER_SIGNAL_SECS: i64 = 120;
/// A chat with no signal is processed after this many idle seconds.
pub const IDLE_AFTER_SECS: i64 = 900;
/// A chat is reprocessed at most this often.
pub const REPROCESS_GAP_SECS: i64 = 3600;
/// And only with at least this many new events.
pub const MIN_NEW_EVENTS: i64 = 6;
/// Chats evaluated by the free filter per sweep.
pub const LOOKAHEAD: usize = 200;
