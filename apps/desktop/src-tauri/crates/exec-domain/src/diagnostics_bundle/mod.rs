//! Build the local diagnostics ZIP from bounded, redacted evidence.

mod collect;
mod issue;
mod redact;

use std::ffi::OsString;
use std::io::{self, Cursor, Write};

use chrono::{DateTime, Utc};
use serde::Serialize;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub use collect::Sources;
pub use issue::issue_url;

const MAX_ARCHIVE_BYTES: usize = 20_000_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub app_version: String,
    pub commit_sha: String,
    pub channel: String,
    pub os: String,
    pub os_version: String,
    pub arch: String,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Flags {
    pub oss_mode: bool,
    pub usage_data_enabled: bool,
}

pub struct Report {
    pub zip: Vec<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Manifest<'a> {
    generated_at: String,
    build: &'a BuildInfo,
    flags: Flags,
    env: EnvSettings,
    files: Vec<ManifestFile<'a>>,
    omissions: collect::Omissions,
}

#[derive(Serialize)]
struct ManifestFile<'a> {
    path: &'a str,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnvSettings {
    exec_log: &'static str,
    exec_metrics: &'static str,
    other_exec_count: usize,
}

/// Collect, redact and compress evidence without writing to the filesystem.
pub fn build_report(
    build: &BuildInfo,
    flags: Flags,
    sources: &Sources,
    env: impl IntoIterator<Item = (OsString, OsString)>,
    now: DateTime<Utc>,
) -> io::Result<Report> {
    let (entries, omissions) = collect::collect(sources);
    let manifest = Manifest {
        generated_at: now.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        build,
        flags,
        env: env_summary(env),
        files: entries
            .iter()
            .map(|e| ManifestFile {
                path: &e.path,
                truncated: e.truncated,
            })
            .collect(),
        omissions,
    };
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let manifest_json = serde_json::to_string_pretty(&manifest).map_err(io::Error::other)?;
    for (path, text) in std::iter::once(("manifest.json", manifest_json.as_str()))
        .chain(entries.iter().map(|e| (e.path.as_str(), e.text.as_str())))
    {
        writer.start_file(path, options).map_err(io::Error::other)?;
        writer.write_all(text.as_bytes())?;
    }
    let zip = writer.finish().map_err(io::Error::other)?.into_inner();
    if zip.len() >= MAX_ARCHIVE_BYTES {
        return Err(io::Error::other(
            "diagnostics archive exceeds the size limit",
        ));
    }
    Ok(Report { zip })
}

fn env_summary(env: impl IntoIterator<Item = (OsString, OsString)>) -> EnvSettings {
    let mut summary = EnvSettings {
        exec_log: "unset",
        exec_metrics: "unset",
        other_exec_count: 0,
    };
    for (name, value) in env {
        match name.to_str() {
            Some("EXEC_LOG") => summary.exec_log = normalized_log_setting(value.to_str()),
            Some("EXEC_METRICS") => {
                summary.exec_metrics = match value.to_str() {
                    Some("0") => "disabled",
                    Some("1") => "enabled",
                    _ => "invalid",
                };
            }
            _ if name.as_encoded_bytes().starts_with(b"EXEC_") => {
                summary.other_exec_count += 1;
            }
            _ => {}
        }
    }
    summary
}

fn level(value: &str) -> Option<&'static str> {
    ["error", "warn", "info", "debug"]
        .into_iter()
        .find(|level| level.eq_ignore_ascii_case(value.trim()))
}

fn normalized_log_setting(value: Option<&str>) -> &'static str {
    let Some(value) = value else { return "invalid" };
    if let Some(level) = level(value) {
        return level;
    }
    if value
        .bytes()
        .all(|byte| byte.is_ascii_whitespace() || byte == b',')
    {
        return "invalid";
    }
    // Recognize target filters, but never expose their target text.
    if value
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .all(|entry| {
            entry.split_once('=').map_or_else(
                || level(entry).is_some(),
                |(target, setting)| {
                    let target = target.trim();
                    !target.is_empty()
                        && target
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"_:-".contains(&byte))
                        && level(setting).is_some()
                },
            )
        })
    {
        "custom"
    } else {
        "invalid"
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[cfg(test)]
#[path = "release_tests.rs"]
mod release_tests;
