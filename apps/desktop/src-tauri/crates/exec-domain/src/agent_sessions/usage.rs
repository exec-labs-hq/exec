//! Repository-scoped coding-harness usage, assembled from local provider data.
//!
//! This is deliberately a read-only, numeric projection.  A provider session
//! may contain prompts, tool arguments, and model output, but this module never
//! persists, serializes, or logs any of them.  It admits only a reviewed working
//! directory, timestamp, and numeric usage fields, then matches the directory
//! to an Exec repository by its canonical Git identity.
//!
//! Provider data is not interchangeable with an invoice.  `cost_usd` is
//! present only when the provider's local record explicitly supplies a cost.
//! The accompanying `cost_accuracy` states whether that number covers every
//! observed usage event.  No model price list or foreign-exchange rate is
//! embedded here.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, Utc};
use rusqlite::{params, Connection, Error, ErrorCode, OpenFlags};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::integrations::{EnabledIntegration, UsageSourceKind};
use super::repository_match;
use super::types::{sanitize_display_text, CoverageState, IntegrationCoverage, RepositoryIdentity};
use crate::store::Repository;

/// A directory walk can encounter a long-lived history.  These caps keep a
/// refresh finite while reporting the result as limited instead of silently
/// calling it complete.
const MAX_SCAN_DEPTH: usize = 5;
const MAX_DIRECTORY_ENTRIES: usize = 20_000;
const MAX_FILES_PER_PROVIDER: usize = 10_000;
/// A database part is stored as one JSON value, so it needs a strict total
/// size cap before deserialization. JSONL transcripts are different: they are
/// streamed one record at a time below and may legitimately grow throughout a
/// long-lived session.
const MAX_DATABASE_PART_BYTES: u64 = 16 * 1024 * 1024;
/// Bound memory for one transcript record. A giant tool-result record is not
/// needed for numeric usage and must not hide later, well-formed usage rows.
const MAX_JSONL_RECORD_BYTES: usize = 1024 * 1024;
const MAX_RECORDS_PER_FILE: usize = 100_000;
const PROVIDER_DEADLINE: Duration = Duration::from_secs(15);
const MAX_LOOKBACK_DAYS: u16 = 365;
const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800; // 2000-01-01 UTC.
const MAX_DATABASE_DIRECTORY_BYTES: usize = 4_096;
const MAX_DATABASE_SESSION_ID_BYTES: usize = 128;
const MAX_MODEL_IDENTIFIER_BYTES: usize = 4_096;
const MAX_DATABASE_TIMESTAMP_BYTES: usize = 128;

// The public façade keeps the established module path stable while each
// bounded component owns one part of the read-only projection.
mod antigravity;
mod antigravity_metadata;
mod antigravity_records;
#[cfg(test)]
mod antigravity_regression_tests;
mod copilot;
#[cfg(test)]
mod copilot_provider_tests;
mod coverage;
mod hermes;
#[cfg(test)]
mod hermes_regression_tests;
mod jsonl_parse;
mod jsonl_projection;
mod jsonl_records;
mod jsonl_walk;
#[cfg(test)]
mod live_usage_probe_tests;
mod models;
mod normalise;
mod opencode;
mod opencode_sql;
#[cfg(test)]
mod projection_regression_tests;
#[cfg(test)]
mod provider_tests;
mod report;
mod scan_types;
#[cfg(test)]
mod session_count_regression_tests;
mod summary;
mod support;
mod targets;
#[cfg(test)]
mod tests;

pub use models::{
    CodingHarnessUsageReport, DailyUsage, HarnessUsage, HarnessUsageSource, ModelUsage,
    RepositoryUsage, UsageCost, UsageCostAccuracy, UsageSourceStatus, UsageSummary,
};
pub use normalise::valid_lookback_days;
pub use support::{CodingHarnessUsageService, UsageProjectionScope};

use antigravity::*;
use copilot::*;
use coverage::*;
use hermes::*;
use jsonl_parse::*;
use jsonl_projection::*;
use jsonl_records::*;
use jsonl_walk::*;
use normalise::*;
use opencode::*;
use report::*;
use scan_types::*;
use summary::*;
use support::*;
use targets::*;
