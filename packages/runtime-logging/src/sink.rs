//! Bounded non-blocking daily-rotating file sink with owner-only permissions.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::Duration;

use tracing_subscriber::fmt::MakeWriter;

/// Daily files kept per service, including today's active log file.
pub(crate) const RETAINED_FILES: usize = 7;
/// Maximum lines buffered in memory before new lines are dropped.
const MAX_BUFFERED_LINES: usize = 1024;
/// Maximum time `shutdown()` waits for the writer thread to drain and flush.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);

enum Message {
    Line(Vec<u8>),
    Shutdown,
}

#[derive(Clone)]
pub(crate) struct BoundedFileWriter {
    tx: SyncSender<Message>,
    closing: Arc<AtomicBool>,
}

pub(crate) struct WorkerGuard {
    tx: SyncSender<Message>,
    closing: Arc<AtomicBool>,
    done: Arc<(Mutex<bool>, Condvar)>,
    handle: Option<JoinHandle<()>>,
}

impl Write for BoundedFileWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if !self.closing.load(Ordering::Acquire) {
            let _ = self.tx.try_send(Message::Line(bytes.to_vec()));
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for BoundedFileWriter {
    type Writer = BoundedFileWriter;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl Drop for WorkerGuard {
    fn drop(&mut self) {
        self.closing.store(true, Ordering::Release);
        let _ = self.tx.try_send(Message::Shutdown);
        let (lock, cvar) = &*self.done;
        let guard = lock.lock().unwrap_or_else(PoisonError::into_inner);
        let (guard, _) = cvar
            .wait_timeout_while(guard, SHUTDOWN_TIMEOUT, |finished| !*finished)
            .unwrap_or_else(PoisonError::into_inner);
        let finished = *guard;
        drop(guard);
        if finished {
            if let Some(handle) = self.handle.take() {
                let _ = handle.join();
            }
        }
    }
}

/// Creates the directory with `0o700`. An existing directory keeps its permissions;
/// only a directory created here is tightened.
pub(crate) fn prepare_directory(directory: &Path) -> Option<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let existed = directory.is_dir();
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory)
            .ok()?;
        if !existed {
            let _ = fs::set_permissions(directory, fs::Permissions::from_mode(0o700));
        }
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(directory).ok()?;
    }
    Some(())
}

pub(crate) fn spawn_file_writer(
    directory: PathBuf,
    service: &'static str,
) -> Option<(BoundedFileWriter, WorkerGuard)> {
    prepare_directory(&directory)?;
    let mut rolling = RollingFile::new(directory, service);
    let today = current_utc_day();
    rolling.ensure_day(&today)?;

    let (tx, rx) = mpsc::sync_channel(MAX_BUFFERED_LINES);
    let closing = Arc::new(AtomicBool::new(false));
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let worker_closing = closing.clone();
    let worker_done = done.clone();

    let handle = std::thread::Builder::new()
        .name(format!("exec-log-{service}"))
        .spawn(move || run_worker(rx, rolling, &worker_closing, &worker_done))
        .ok()?;

    Some((
        BoundedFileWriter {
            tx: tx.clone(),
            closing: closing.clone(),
        },
        WorkerGuard {
            tx,
            closing,
            done,
            handle: Some(handle),
        },
    ))
}

fn run_worker(
    rx: Receiver<Message>,
    mut rolling: RollingFile,
    closing: &AtomicBool,
    done: &(Mutex<bool>, Condvar),
) {
    while let Ok(message) = rx.recv() {
        match message {
            Message::Line(line) => rolling.write_line(&current_utc_day(), &line),
            Message::Shutdown => break,
        }
        while let Ok(queued) = rx.try_recv() {
            match queued {
                Message::Line(line) => rolling.write_line(&current_utc_day(), &line),
                Message::Shutdown => {
                    rolling.flush();
                    mark_done(done);
                    return;
                }
            }
        }
        rolling.flush();
        if closing.load(Ordering::Acquire) {
            break;
        }
    }
    while let Ok(Message::Line(line)) = rx.try_recv() {
        rolling.write_line(&current_utc_day(), &line);
    }
    rolling.flush();
    mark_done(done);
}

fn mark_done(done: &(Mutex<bool>, Condvar)) {
    let (lock, cvar) = done;
    *lock.lock().unwrap_or_else(PoisonError::into_inner) = true;
    cvar.notify_all();
}

fn current_utc_day() -> String {
    chrono::Utc::now().format("%Y-%m-%d").to_string()
}

pub(crate) struct RollingFile {
    directory: PathBuf,
    service: &'static str,
    current_day: String,
    file: Option<File>,
}

impl RollingFile {
    pub(crate) fn new(directory: PathBuf, service: &'static str) -> Self {
        Self {
            directory,
            service,
            current_day: String::new(),
            file: None,
        }
    }

    pub(crate) fn ensure_day(&mut self, day: &str) -> Option<()> {
        if self.file.is_some() && self.current_day == day {
            return Some(());
        }
        self.flush();
        let active_name = format!("exec-{}.{day}.log", self.service);
        let path = self.directory.join(&active_name);
        let file = open_owner_only(&path)?;
        self.current_day = day.to_owned();
        self.file = Some(file);
        prune_retained_files(&self.directory, self.service, &active_name, RETAINED_FILES);
        Some(())
    }

    pub(crate) fn write_line(&mut self, day: &str, line: &[u8]) {
        if self.ensure_day(day).is_none() {
            return;
        }
        if let Some(file) = &mut self.file {
            let _ = file.write_all(line);
        }
    }

    pub(crate) fn flush(&mut self) {
        if let Some(file) = &mut self.file {
            let _ = file.flush();
        }
    }
}

fn open_owner_only(path: &Path) -> Option<File> {
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let file = options.open(path).ok()?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Some(file)
}

pub(crate) fn prune_retained_files(
    directory: &Path,
    service: &str,
    active_name: &str,
    retained_files: usize,
) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let prefix = format!("exec-{service}.");
    let mut others: Vec<String> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| name.starts_with(&prefix) && name.ends_with(".log") && name != active_name)
        .collect();
    others.sort_unstable();
    let keep_others = retained_files.saturating_sub(1);
    if others.len() > keep_others {
        for stale in &others[..others.len() - keep_others] {
            let _ = fs::remove_file(directory.join(stale));
        }
    }
}
