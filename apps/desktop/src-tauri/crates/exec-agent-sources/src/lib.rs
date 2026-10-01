//! `exec-agent-sources`: Built-in agent adapters, history discovery, and parsers.

pub mod adapters;
pub mod contracts;
pub mod coverage;
pub mod cursor;
pub mod limits;
pub mod mcp_config;
pub mod path_policy;
pub mod registry;

pub use adapters::{adapter_for, all_adapters};
pub use contracts::{NormalizedEvent, NormalizedTrajectory, SourceAdapter, SourceError};
pub use coverage::SourceCoverage;
pub use cursor::{
    scan_files_with_manifest, scan_files_with_manifest_streaming, FileCheckpoint,
    ProcessedFileInfo, SourceCursor,
};
pub use path_policy::{validate_path, PathPolicyError};
pub use registry::{
    is_valid_harness, normalize_harness_id, AgentCategory, AgentMeta, BUILTIN_AGENT_CATALOG,
    CANONICAL_HARNESS_IDS,
};
