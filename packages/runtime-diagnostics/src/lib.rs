//! Generated, bounded local event recording for Rust processes outside Tauri.
//!
//! It does not expose a generic event API. Callers can emit only lifecycle and
//! health transitions, which prevents sidecar failures from becoming a sink for
//! audio, memory content, command lines, or environment values.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

pub mod generated {
    #![allow(
        dead_code,
        clippy::clone_on_copy,
        clippy::derivable_impls,
        clippy::enum_variant_names,
        clippy::large_enum_variant
    )]

    include!(concat!(
        env!("OUT_DIR"),
        "/diagnostics_contract.generated.rs"
    ));
}

const SEGMENT_LIMIT: u64 = 1 << 20;
const RETENTION_LIMIT: u64 = 32 << 20;
const RETENTION_AGE_SECONDS: u64 = 7 * 24 * 60 * 60;

/// A process-local, best-effort event writer.
///
/// Sidecars call it only at startup, shutdown, and non-real-time state
/// transitions. Every filesystem failure is a silent no-op by design.
pub struct RuntimeRecorder {
    root: Option<PathBuf>,
    build: Build,
    resource: Resource,
    started: Instant,
    sequence: AtomicU64,
    dropped: AtomicU64,
}

/// The only sidecar identities this crate may construct today.
#[derive(Clone, Copy)]
pub enum RuntimeKind {
    Engine,
    Memory,
}

impl RuntimeKind {
    fn resource_fields(self) -> (&'static str, &'static str) {
        match self {
            Self::Engine => ("exec.engine", "engine"),
            Self::Memory => ("exec.memory", "memory"),
        }
    }
}

impl RuntimeRecorder {
    pub fn from_environment(kind: RuntimeKind) -> Self {
        let (service_name, runtime) = kind.resource_fields();
        let now = now_millis();
        let root = std::env::var_os("EXEC_DIAGNOSTICS_DIR")
            .map(PathBuf::from)
            .filter(|path| initialize_root(path).is_ok());
        let recorder = Self {
            root,
            build: Build {
                app_version: environment_or("EXEC_APP_VERSION", env!("CARGO_PKG_VERSION")),
                commit_sha: environment_or("EXEC_BUILD_COMMIT", "unknown"),
                channel: build_channel(),
                os: std::env::consts::OS.into(),
                os_version: "unknown".into(),
                arch: std::env::consts::ARCH.into(),
            },
            resource: Resource {
                service_name: service_name.into(),
                runtime: runtime.into(),
                process_epoch: uuid::Uuid::new_v4().to_string(),
                pid: std::process::id(),
                parent_pid: parent_pid(),
                process_started_at: rfc3339_from_millis(now),
            },
            started: Instant::now(),
            sequence: AtomicU64::new(0),
            dropped: AtomicU64::new(0),
        };
        recorder.lifecycle("started", "process_started");
        recorder
    }

    pub fn lifecycle(&self, state: &'static str, reason_code: &'static str) {
        if !matches!(state, "started" | "rotated" | "shutdown" | "degraded")
            || !safe_code(reason_code)
        {
            return;
        }
        self.write(Envelope {
            schema_version: 1,
            severity: "info",
            occurred_at_ms: now_millis(),
            monotonic_ms: self.started.elapsed().as_millis() as u64,
            sequence: self.sequence.fetch_add(1, Ordering::Relaxed) + 1,
            dropped_since_last: self.dropped.load(Ordering::Acquire),
            build: &self.build,
            resource: &self.resource,
            kind: "recorder.lifecycle",
            attributes: LifecycleAttributes { state, reason_code },
        });
    }

    pub fn health_changed(
        &self,
        subsystem: &'static str,
        state: &'static str,
        reason_code: &'static str,
    ) {
        if !safe_code(subsystem)
            || !matches!(state, "healthy" | "recovering" | "unavailable" | "unknown")
            || !safe_code(reason_code)
        {
            return;
        }
        self.write(Envelope {
            schema_version: 1,
            severity: if state == "healthy" { "info" } else { "warn" },
            occurred_at_ms: now_millis(),
            monotonic_ms: self.started.elapsed().as_millis() as u64,
            sequence: self.sequence.fetch_add(1, Ordering::Relaxed) + 1,
            dropped_since_last: self.dropped.load(Ordering::Acquire),
            build: &self.build,
            resource: &self.resource,
            kind: "health.changed",
            attributes: HealthAttributes {
                subsystem,
                state,
                reason_code,
            },
        });
    }

    fn write<T: Serialize>(&self, event: Envelope<'_, T>) {
        let Some(root) = &self.root else {
            return;
        };
        let sequence = event.sequence;
        let dropped_since_last = event.dropped_since_last;
        let Ok(mut bytes) = serde_json::to_vec(&event) else {
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        };
        bytes.push(b'\n');
        // Leave room for the lifecycle record written when an event starts a
        // new segment. A single event is always bounded below the segment cap.
        if bytes.len() as u64 > SEGMENT_LIMIT.saturating_sub(1_024) {
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        }
        let path = root.join(format!("events-{}.jsonl", self.resource.process_epoch));
        let current_size = fs::metadata(&path)
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        if current_size.saturating_add(bytes.len() as u64) > SEGMENT_LIMIT {
            // Archive the completed active segment and reopen its stable name.
            // This is real rotation, not one post-overflow file per record.
            let rotated = root.join(format!(
                "events-{}-{}.jsonl",
                self.resource.process_epoch, sequence
            ));
            if fs::rename(&path, &rotated).is_ok() && append_private(&path, &bytes).is_ok() {
                self.dropped
                    .compare_exchange(dropped_since_last, 0, Ordering::AcqRel, Ordering::Acquire)
                    .ok();
                self.write_rotation_record(&path);
            } else {
                self.dropped.fetch_add(1, Ordering::Relaxed);
            }
        } else {
            if append_private(&path, &bytes).is_ok() {
                self.dropped
                    .compare_exchange(dropped_since_last, 0, Ordering::AcqRel, Ordering::Acquire)
                    .ok();
            } else {
                self.dropped.fetch_add(1, Ordering::Relaxed);
            }
        }
    }

    fn write_rotation_record(&self, path: &Path) {
        let event = Envelope {
            schema_version: 1,
            severity: "info",
            occurred_at_ms: now_millis(),
            monotonic_ms: self.started.elapsed().as_millis() as u64,
            sequence: self.sequence.fetch_add(1, Ordering::Relaxed) + 1,
            dropped_since_last: self.dropped.load(Ordering::Acquire),
            build: &self.build,
            resource: &self.resource,
            kind: "recorder.lifecycle",
            attributes: LifecycleAttributes {
                state: "rotated",
                reason_code: "segment_rotated",
            },
        };
        if let Ok(mut bytes) = serde_json::to_vec(&event) {
            bytes.push(b'\n');
            if bytes.len() as u64 <= SEGMENT_LIMIT {
                let _ = append_private(path, &bytes);
            }
        }
    }
}

#[derive(Serialize)]
struct Build {
    app_version: String,
    commit_sha: String,
    channel: String,
    os: String,
    os_version: String,
    arch: String,
}

#[derive(Serialize)]
struct Resource {
    service_name: String,
    runtime: String,
    process_epoch: String,
    pid: u32,
    parent_pid: Option<u32>,
    process_started_at: String,
}

#[derive(Serialize)]
struct Envelope<'a, T: Serialize> {
    schema_version: u8,
    severity: &'static str,
    occurred_at_ms: u64,
    monotonic_ms: u64,
    sequence: u64,
    dropped_since_last: u64,
    build: &'a Build,
    resource: &'a Resource,
    kind: &'static str,
    attributes: T,
}

#[derive(Serialize)]
struct LifecycleAttributes {
    state: &'static str,
    reason_code: &'static str,
}

#[derive(Serialize)]
struct HealthAttributes {
    subsystem: &'static str,
    state: &'static str,
    reason_code: &'static str,
}

fn append_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)
}

fn initialize_root(path: &Path) -> std::io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
    }
    prune(path);
    Ok(())
}

fn prune(root: &Path) {
    let now = now_millis();
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut total = 0_u64;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("jsonl") {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(now);
        if now.saturating_sub(modified) > RETENTION_AGE_SECONDS * 1_000 {
            let _ = fs::remove_file(path);
            continue;
        }
        total = total.saturating_add(metadata.len());
        files.push((modified, metadata.len(), path));
    }
    files.sort_by_key(|(modified, _, _)| *modified);
    for (_, size, path) in files {
        if total <= RETENTION_LIMIT {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

fn environment_or(name: &str, fallback: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .unwrap_or_else(|| fallback.into())
}

fn build_channel() -> String {
    match std::env::var("EXEC_BUILD_CHANNEL").as_deref() {
        Ok("packaged") => "packaged",
        Ok("service") => "service",
        _ => "development",
    }
    .into()
}

fn safe_code(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_' || byte == b'-'
        })
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// Converts the Unix epoch to RFC 3339 without introducing a sidecar runtime
/// dependency solely for diagnostic formatting. The date conversion is the
/// proleptic Gregorian algorithm from Howard Hinnant's public-domain work.
fn rfc3339_from_millis(milliseconds: u64) -> String {
    let seconds = milliseconds / 1_000;
    let millis = milliseconds % 1_000;
    let days = (seconds / 86_400) as i64;
    let seconds_of_day = seconds % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let day_of_year = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    let year = year + if month <= 2 { 1 } else { 0 };
    let hour = seconds_of_day / 3_600;
    let minute = (seconds_of_day % 3_600) / 60;
    let second = seconds_of_day % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn parent_pid() -> Option<u32> {
    #[cfg(unix)]
    {
        Some(libc_getppid())
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[cfg(unix)]
fn libc_getppid() -> u32 {
    unsafe extern "C" {
        fn getppid() -> i32;
    }
    unsafe { getppid() as u32 }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_types_decode_the_committed_v1_golden() {
        let event: generated::RequestCompletedEvent = serde_json::from_str(include_str!(
            "../../core/test/golden/observability/api-request-completed.v1.json"
        ))
        .expect("the generated Rust contract must decode the shared golden");

        assert_eq!(event.kind, "request.completed");
        assert_eq!(event.resource.service_name, "exec.api");
    }

    #[test]
    fn lifecycle_and_health_records_are_private_and_schema_shaped() {
        let root = std::env::temp_dir().join(format!(
            "exec-runtime-diagnostics-test-{}-{}",
            std::process::id(),
            now_millis()
        ));
        std::env::set_var("EXEC_DIAGNOSTICS_DIR", &root);
        let recorder = RuntimeRecorder::from_environment(RuntimeKind::Engine);
        recorder.health_changed("audio", "unavailable", "engine_exit_nonzero");
        recorder.lifecycle("shutdown", "process_stopping");
        std::env::remove_var("EXEC_DIAGNOSTICS_DIR");

        let file = fs::read_dir(&root)
            .expect("event directory")
            .flatten()
            .map(|entry| entry.path())
            .find(|path| path.extension().and_then(|value| value.to_str()) == Some("jsonl"))
            .expect("event segment");
        let events = fs::read_to_string(&file)
            .expect("event segment")
            .lines()
            .map(|line| {
                let _: generated::DiagnosticEventSchema =
                    serde_json::from_str(line).expect("generated contract event");
                serde_json::from_str::<serde_json::Value>(line).expect("JSON event")
            })
            .collect::<Vec<_>>();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0]["kind"], "recorder.lifecycle");
        assert_eq!(events[1]["kind"], "health.changed");
        assert_eq!(events[2]["attributes"]["state"], "shutdown");
        assert_eq!(events[1]["resource"]["runtime"], "engine");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&root)
                    .expect("directory metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(&file)
                    .expect("file metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn process_start_wall_time_is_rfc3339() {
        assert_eq!(rfc3339_from_millis(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(
            rfc3339_from_millis(1_706_745_600_123),
            "2024-02-01T00:00:00.123Z"
        );
    }
}
