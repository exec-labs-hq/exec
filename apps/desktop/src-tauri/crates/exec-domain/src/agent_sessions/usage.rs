//! Machine-wide coding-harness usage, assembled from local provider data.
//!
//! This is deliberately a read-only, numeric projection.  A provider session
//! may contain prompts, tool arguments, and model output, but this module never
//! persists, serializes, or logs any of them.  It admits only a timestamp, a
//! model name, and numeric usage fields.
//!
//! Every reader normalizes into the same disjoint token breakdown (see
//! `summary::TokenTotals`), so harnesses are directly comparable.  Cost is the
//! harness's own recorded cost when it has one, and otherwise a list-price
//! estimate from a vendored price snapshot (see `pricing`).  Tokens with no
//! known price are reported as unpriced rather than hidden in a low total.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, Utc};
use rusqlite::{params, Connection, Error, ErrorCode, OpenFlags};
use serde::Serialize;

use super::integrations::{EnabledIntegration, UsageSourceKind};
use super::types::sanitize_display_text;

/// A directory walk can encounter a long-lived history.  These caps keep a
/// refresh finite while reporting the result as limited instead of silently
/// calling it complete.
const MAX_SCAN_DEPTH: usize = 5;
const MAX_DIRECTORY_ENTRIES: usize = 20_000;
const MAX_FILES_PER_PROVIDER: usize = 10_000;
/// Bound memory for one transcript record. A giant tool-result record is not
/// needed for numeric usage and must not hide later, well-formed usage rows.
const MAX_JSONL_RECORD_BYTES: usize = 1024 * 1024;
const MAX_RECORDS_PER_FILE: usize = 100_000;
const PROVIDER_DEADLINE: Duration = Duration::from_secs(15);
const MAX_LOOKBACK_DAYS: u16 = 365;
const MIN_USABLE_UNIX_SECONDS: i64 = 946_684_800; // 2000-01-01 UTC.
const MAX_DATABASE_DIRECTORY_BYTES: usize = 4_096;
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
mod pricing;
#[cfg(test)]
mod provider_tests;
mod report;
mod scan_types;
mod summary;
mod support;
#[cfg(test)]
mod tests;

pub use models::CodingHarnessUsageReport;
pub use normalise::valid_lookback_days;
pub use support::CodingHarnessUsageService;

use antigravity::*;
use copilot::*;
use hermes::*;
use jsonl_parse::*;
use jsonl_projection::*;
use jsonl_records::*;
use jsonl_walk::*;
use models::*;
use normalise::*;
use opencode::*;
use report::*;
use scan_types::*;
use summary::*;
use support::*;
