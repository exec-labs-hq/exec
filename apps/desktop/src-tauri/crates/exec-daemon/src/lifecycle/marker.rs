//! A durable clean-exit fact, consumed at boot while holding the data-root lock.
use super::ShutdownOutcome;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const NAME: &str = "execd-clean-shutdown";
const PREFIX: &str = "exec-clean-v1:";
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviousExit {
    Clean { at_ms: i64 },
    Unexpected,
}
impl PreviousExit {
    pub fn wording(self) -> &'static str {
        match self {
            Self::Clean { .. } => "quit",
            Self::Unexpected => "stopped unexpectedly",
        }
    }
}
pub struct ShutdownMarker {
    root: PathBuf,
    finished: bool,
}
impl ShutdownMarker {
    /// Absence is crash evidence, never a guess about sleep or Console visibility.
    /// Clearing and syncing now ensures the next crash cannot reuse an old fact.
    pub fn begin(root: &Path) -> io::Result<(Self, PreviousExit)> {
        let path = root.join(NAME);
        let previous = match read(&path) {
            Ok(at_ms) => PreviousExit::Clean { at_ms },
            Err(error) if error.kind() == io::ErrorKind::NotFound => PreviousExit::Unexpected,
            // A malformed/private-file violation does not count as a clean exit.
            Err(_) => PreviousExit::Unexpected,
        };
        match fs::remove_file(&path) {
            Ok(()) => sync_directory(root)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        Ok((
            Self {
                root: root.into(),
                finished: false,
            },
            previous,
        ))
    }
    /// Call only after every writer is joined and a successful storage checkpoint.
    /// A caller must never manufacture checkpoint success from a best-effort API.
    pub fn finish(
        &mut self,
        outcome: ShutdownOutcome,
        checkpoint_succeeded: bool,
        at_ms: i64,
    ) -> io::Result<bool> {
        if self.finished || !outcome.is_clean() || !checkpoint_succeeded || at_ms < 0 {
            return Ok(false);
        }
        let temporary = self
            .root
            .join(format!(".exec-exit-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&temporary)?;
            file.write_all(format!("{PREFIX}{at_ms}").as_bytes())?;
            file.sync_all()?;
            fs::rename(&temporary, self.root.join(NAME))?;
            sync_directory(&self.root)
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result?;
        self.finished = true;
        Ok(true)
    }
}
fn read(path: &Path) -> io::Result<i64> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.len() > 64
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != unsafe { libc::geteuid() }
    {
        return Err(io::Error::other("invalid exit evidence"));
    }
    let mut text = String::new();
    file.take(65).read_to_string(&mut text)?;
    let at_ms = text
        .strip_prefix(PREFIX)
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|at_ms| *at_ms >= 0)
        .ok_or_else(|| io::Error::other("invalid exit evidence"))?;
    Ok(at_ms)
}
fn sync_directory(root: &Path) -> io::Result<()> {
    File::open(root)?.sync_all()
}
