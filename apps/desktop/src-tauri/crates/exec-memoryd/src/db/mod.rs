//! Database module for exec-memoryd (SQLite WAL, migrations, CRUD, FTS).

mod backfill_v2;
pub mod backup;
mod candidate_encoding;
pub mod migrate;
pub mod open;
pub mod queries_candidate;
pub mod queries_candidate_list;
pub mod queries_events;
pub mod queries_evidence;
pub mod queries_feedback;
pub mod queries_judgment;
pub mod queries_memory;
pub mod queries_memory_intake;
pub mod queries_memory_list;
pub mod queries_memory_state;
pub mod queries_overview;
pub mod queries_processing;
pub mod queries_settings;
pub mod queries_source;
pub mod queries_trajectory;
pub mod session_text;
pub mod write;

pub use backup::create_backup;
pub use migrate::run_migrations;
pub use open::open_database;
pub use write::DbHandle;
