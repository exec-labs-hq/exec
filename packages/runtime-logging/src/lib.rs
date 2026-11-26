//! The only logging setup for Exec Rust processes.
//!
//! Call sites use the `tracing` macros directly (`tracing::info!`, `warn!`,
//! `error!`); this crate owns everything else: where lines go, their shape,
//! redaction, and retention. Lines are JSON with the same core keys as the
//! API and the Node processes (`time`, `level`, `msg`, `service`), so one
//! query works across every runtime.
//!
//! Logging never blocks a caller: lines pass through a bounded channel to a
//! writer thread and are dropped, not queued without bound, when it is full.

mod directory;
mod layer;
mod sink;

use std::io::IsTerminal;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Mutex, PoisonError};

use tracing_subscriber::filter::Targets;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

pub use directory::default_directory;
pub use layer::capture_json_lines;
use sink::{BoundedFileWriter, WorkerGuard};

const DEFAULT_FILTER: &str = "info";
/// Filter override, in `tracing` target syntax: `debug` or `info,exec_daemon=debug`.
const FILTER_ENV: &str = "EXEC_LOG";

/// Holds the writer thread alive for the life of the process. It lives here,
/// not with the caller, because the desktop app ends in `process::exit`, which
/// never drops a local variable.
static FILE_GUARD: Mutex<Option<WorkerGuard>> = Mutex::new(None);
/// Initializes process-wide logging. Call once, first thing in `main`. A second
/// call, or an unwritable directory, degrades to fewer sinks and never fails
/// the process.
pub fn init(service: &'static str) {
    let filter = std::env::var(FILTER_ENV)
        .ok()
        .and_then(|value| parse_filter(&value))
        .unwrap_or_else(|| parse_filter(DEFAULT_FILTER).expect("static filter is valid"));

    let (file_layer, file_guard) = match file_writer(service) {
        Some((writer, guard)) => (Some(layer::JsonLayer::new(service, writer)), Some(guard)),
        None => (None, None),
    };
    // A terminal means a developer is watching; a pipe or null means the file is
    // the record, so a second copy would only be forwarded and duplicated.
    let stderr_layer = std::io::stderr()
        .is_terminal()
        .then(|| layer::JsonLayer::new(service, std::io::stderr));

    let installed = tracing_subscriber::registry()
        .with(file_layer)
        .with(stderr_layer)
        .with(filter)
        .try_init()
        .is_ok();
    if installed {
        *FILE_GUARD.lock().unwrap_or_else(PoisonError::into_inner) = file_guard;
        install_panic_logging();
    }
}

/// Logs where a thread panicked, then runs the hook that was already installed.
/// The payload is never logged: a panic message can quote the person's data.
fn install_panic_logging() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info.location().map(ToString::to_string).unwrap_or_default();
        let thread = std::thread::current();
        tracing::error!(target: "panic", location, thread = thread.name().unwrap_or("unnamed"), "thread panicked");
        previous(info);
    }));
}

/// Flushes buffered lines. Call it before an explicit `process::exit`.
pub fn shutdown() {
    drop(
        FILE_GUARD
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take(),
    );
}

/// Accepts `level` or `target=level` entries, comma separated. `Targets` alone
/// would treat a typo such as `loud` as a target name and silence every other
/// line, so a bad value is rejected and the caller falls back to the default.
fn is_allowed_level(level: &str) -> bool {
    matches!(
        level.to_ascii_lowercase().as_str(),
        "error" | "warn" | "info" | "debug"
    )
}

fn parse_filter(value: &str) -> Option<Targets> {
    let mut normalized = Vec::new();
    for entry in value.split(',').map(str::trim).filter(|s| !s.is_empty()) {
        let valid = match entry.split_once('=') {
            Some((target, level)) => {
                !target.trim().is_empty()
                    && !level.trim().is_empty()
                    && !level.contains('=')
                    && is_allowed_level(level.trim())
            }
            None => is_allowed_level(entry),
        };
        if !valid {
            return None;
        }
        normalized.push(entry);
    }
    if normalized.is_empty() {
        return None;
    }
    Targets::from_str(&normalized.join(",")).ok()
}

fn file_writer(service: &'static str) -> Option<(BoundedFileWriter, WorkerGuard)> {
    let directory: PathBuf = default_directory()?;
    sink::spawn_file_writer(directory, service)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_accepts_levels_per_target_levels_and_trailing_commas() {
        assert!(parse_filter("debug").is_some());
        assert!(parse_filter("DEBUG").is_some());
        assert!(parse_filter("info, exec_daemon=debug").is_some());
        assert!(parse_filter("info,exec_daemon=debug,").is_some());
    }

    #[test]
    fn filter_rejects_off_trace_and_typos_instead_of_silencing_logs() {
        assert!(parse_filter("off").is_none());
        assert!(parse_filter("OFF").is_none());
        assert!(parse_filter("trace").is_none());
        assert!(parse_filter("TRACE").is_none());
        assert!(parse_filter("info,exec_daemon=off").is_none());
        assert!(parse_filter("info,exec_daemon=trace").is_none());
        assert!(parse_filter("loud").is_none());
        assert!(parse_filter("info,foo=bar").is_none());
        assert!(parse_filter("").is_none());
        assert!(parse_filter(" , ").is_none());
    }

    #[test]
    fn daily_retention_keeps_seven_files_including_today_and_enforces_0600() {
        let dir = tempfile::tempdir().unwrap();
        let mut rolling = sink::RollingFile::new(dir.path().to_path_buf(), "svc");
        for day in 1..=9 {
            let date = format!("2026-11-{day:02}");
            rolling.write_line(&date, b"{\"msg\":\"ok\"}\n");
            rolling.flush();
        }
        let mut names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        assert_eq!(names.len(), sink::RETAINED_FILES);
        assert_eq!(names.first().unwrap(), "exec-svc.2026-11-03.log");
        assert_eq!(names.last().unwrap(), "exec-svc.2026-11-09.log");

        // Re-pruning on the same active day keeps all 7 files including today's file.
        sink::prune_retained_files(
            dir.path(),
            "svc",
            "exec-svc.2026-11-09.log",
            sink::RETAINED_FILES,
        );
        let count = std::fs::read_dir(dir.path()).unwrap().count();
        assert_eq!(count, sink::RETAINED_FILES);

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join("exec-svc.2026-11-09.log"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[cfg(unix)]
    #[test]
    fn existing_directory_keeps_its_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        sink::prepare_directory(dir.path()).unwrap();
        let mode = std::fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755);
    }
}
