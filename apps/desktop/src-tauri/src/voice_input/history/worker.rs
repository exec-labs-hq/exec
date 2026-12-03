use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc as sync, Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::Connection;
use tauri::AppHandle;
use tokio::sync::{mpsc, oneshot};

use super::store::{self, Page, Query, Status};
use super::{
    changed, database_failure, observe, queue_failure, CaptureScope, Entry, Failure, Owner, Result,
};

const READ_CAPACITY: usize = 8;
const WRITE_CAPACITY: usize = 64;
const EXIT_GRACE: Duration = Duration::from_millis(750);
#[cfg(test)]
#[path = "worker_tests.rs"]
mod tests;

pub(super) enum Read {
    List(Query, oneshot::Sender<Result<Page>>),
    Status(oneshot::Sender<Result<Status>>),
}

pub(super) enum Write {
    Record(Box<AppHandle>, CaptureScope, Entry),
    Change(Owner, Change, oneshot::Sender<Result<bool>>),
    Purge(String, oneshot::Sender<Result<()>>),
    Flush(sync::SyncSender<()>),
}

pub(super) enum Change {
    Delete(String),
    Clear,
    SetEnabled(bool),
}

impl Change {
    pub(super) fn operation(&self) -> &'static str {
        match self {
            Self::Delete(_) => "delete",
            Self::Clear => "clear",
            Self::SetEnabled(_) => "set_enabled",
        }
    }
}

struct Request<T> {
    started: Instant,
    value: T,
}

pub(crate) struct History {
    reader: mpsc::Sender<Request<(Owner, Read)>>,
    writer: mpsc::Sender<Request<Write>>,
    pub(super) revision: Arc<AtomicU64>,
}

impl History {
    pub(crate) fn start(data_root: &Path) -> Self {
        let (reader, reads) = mpsc::channel(READ_CAPACITY);
        let (writer, writes) = mpsc::channel(WRITE_CAPACITY);
        let path = Arc::new(Database {
            root: data_root.join("voice-history"),
            initialized: Mutex::new(false),
        });
        let revision = Arc::new(AtomicU64::new(0));
        let read_path = path.clone();
        let write_revision = revision.clone();
        spawn("voice-history-read", move || run_reader(read_path, reads));
        spawn("voice-history-write", move || {
            run_writer(path, writes, write_revision)
        });
        Self {
            reader,
            writer,
            revision,
        }
    }

    pub(super) fn read(&self, owner: Owner, job: Read) -> Result<()> {
        let operation = match job {
            Read::List(..) => "list",
            Read::Status(..) => "status",
        };
        submit(&self.reader, (owner, job), operation)
    }

    pub(super) fn write(&self, job: Write) -> Result<()> {
        let operation = match &job {
            Write::Record(..) => "record",
            Write::Change(_, change, _) => change.operation(),
            Write::Purge(..) => "purge",
            Write::Flush(..) => "flush",
        };
        submit(&self.writer, job, operation)
    }

    /// Drain accepted writes on graceful app exit, with the same bounded exit policy as the bridge.
    pub(crate) fn flush(&self) {
        let (reply, done) = sync::sync_channel(1);
        let started = Instant::now();
        if self.write(Write::Flush(reply)).is_ok() {
            let outcome = done
                .recv_timeout(EXIT_GRACE)
                .map_err(|_| Failure::Unavailable);
            observe("flush", started, outcome);
        }
    }

    /// Only called for an account ID confirmed deleted by Clerk.
    pub(super) async fn purge(&self, owner: String) -> bool {
        let started = Instant::now();
        let (reply, done) = oneshot::channel();
        if !tokio::time::timeout(
            Duration::from_secs(2),
            self.writer.send(Request {
                started,
                value: Write::Purge(owner, reply),
            }),
        )
        .await
        .is_ok_and(|result| result.is_ok())
        {
            observe("purge", started, Err(Failure::Unavailable));
            return false;
        }
        match tokio::time::timeout(Duration::from_secs(2), done).await {
            Ok(Ok(outcome)) => outcome.is_ok(),
            _ => {
                tracing::warn!(target: "voice-history", "voice history purge reply was unavailable");
                false
            }
        }
    }
}

fn submit<T>(queue: &mpsc::Sender<Request<T>>, value: T, operation: &'static str) -> Result<()> {
    let started = Instant::now();
    queue.try_send(Request { started, value }).map_err(|error| {
        let failure = queue_failure(error);
        observe(operation, started, Err(failure));
        failure
    })
}

fn spawn(name: &'static str, run: impl FnOnce() + Send + 'static) {
    if let Err(error) = std::thread::Builder::new().name(name.into()).spawn(run) {
        tracing::error!(target: "voice-history", worker = name, kind = ?error.kind(), "voice history worker could not start");
    }
}

struct Database {
    root: PathBuf,
    initialized: Mutex<bool>,
}

impl Database {
    fn connect(&self, reader: bool) -> Result<Connection> {
        // Coordinate only first open and schema migration. No query takes this lock.
        let mut initialized = self.initialized.lock().map_err(|_| Failure::Unavailable)?;
        if !reader || !*initialized {
            let db = store::open(&self.root).map_err(|_| Failure::Unavailable)?;
            *initialized = true;
            if !reader {
                return Ok(db);
            }
        }
        store::open_reader(&self.root).map_err(|_| Failure::Unavailable)
    }
}

fn run_reader(path: Arc<Database>, mut jobs: mpsc::Receiver<Request<(Owner, Read)>>) {
    let mut db = None;
    while let Some(Request {
        started,
        value: (owner, job),
    }) = jobs.blocking_recv()
    {
        let connection = connect(&path, &mut db, true);
        let (operation, outcome) = match job {
            Read::List(query, reply) => (
                "list",
                reply_with(
                    reply,
                    owner.current().and_then(|()| {
                        store::list(connection?, &owner.id, query).map_err(database_failure)
                    }),
                ),
            ),
            Read::Status(reply) => (
                "status",
                reply_with(
                    reply,
                    owner.current().and_then(|()| {
                        store::status(connection?, &owner.id).map_err(database_failure)
                    }),
                ),
            ),
        };
        observe(operation, started, outcome);
    }
}

fn run_writer(
    path: Arc<Database>,
    mut jobs: mpsc::Receiver<Request<Write>>,
    revision: Arc<AtomicU64>,
) {
    let mut db = None;
    // A successful deletion can precede Clerk's session teardown. Keep the
    // denied IDs until this process exits so a stale session cannot repopulate rows.
    let mut deleted = HashSet::new();
    while let Some(Request { started, value }) = jobs.blocking_recv() {
        if let Write::Flush(reply) = value {
            let _ = reply.send(());
            continue;
        }
        let connection = connect(&path, &mut db, false);
        let (operation, outcome) = match value {
            Write::Record(app, scope, entry) => (
                "record",
                (|| {
                    if !deleted.contains(&scope.owner.id)
                        && scope.can_record(revision.load(Ordering::Acquire))?
                        && store::insert(connection?, &scope.owner.id, entry)
                            .map_err(database_failure)?
                    {
                        changed(&app, &scope.owner.id);
                    }
                    Ok(())
                })(),
            ),
            Write::Change(owner, change, reply) => (
                change.operation(),
                reply_with(
                    reply,
                    (|| {
                        owner.current()?;
                        if deleted.contains(&owner.id) {
                            return Err(Failure::Unavailable);
                        }
                        let db = connection?;
                        let is_single_delete = matches!(&change, Change::Delete(_));
                        let changed = match change {
                            Change::Delete(id) => store::delete(db, &owner.id, &id),
                            Change::Clear => store::clear(db, &owner.id).map(|()| true),
                            Change::SetEnabled(enabled) => {
                                store::set_enabled(db, &owner.id, enabled)
                            }
                        }
                        .map_err(database_failure)?;
                        if changed && !is_single_delete {
                            revision.fetch_add(1, Ordering::AcqRel);
                        }
                        Ok(changed)
                    })(),
                ),
            ),
            Write::Purge(owner, reply) => (
                "purge",
                reply_with(
                    reply,
                    (|| {
                        deleted.insert(owner.clone());
                        revision.fetch_add(1, Ordering::AcqRel);
                        store::purge(connection?, &owner).map_err(database_failure)
                    })(),
                ),
            ),
            Write::Flush(_) => unreachable!(),
        };
        observe(operation, started, outcome);
    }
}

fn connect<'a>(
    path: &Database,
    db: &'a mut Option<Connection>,
    reader: bool,
) -> Result<&'a mut Connection> {
    if db.is_none() {
        *db = Some(path.connect(reader)?);
    }
    db.as_mut().ok_or(Failure::Unavailable)
}

fn reply_with<T>(sender: oneshot::Sender<Result<T>>, value: Result<T>) -> Result<()> {
    let outcome = value.as_ref().map(|_| ()).map_err(|error| *error);
    let _ = sender.send(value);
    outcome
}
