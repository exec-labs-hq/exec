use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

const POLL_INTERVAL: Duration = Duration::from_millis(25);
const MAX_REPLY_BYTES: u64 = 256 * 1024;

pub(super) fn write_request(worker_dir: &Path, id: &str, body: &[u8]) -> Result<(), String> {
    let outbox = worker_dir.join("outbox");
    fs::create_dir_all(&outbox).map_err(|error| error.to_string())?;
    let temporary = outbox.join(format!("{id}.json.tmp"));
    let final_path = outbox.join(format!("{id}.json"));
    write_atomic(&outbox, &temporary, &final_path, body)
}

pub(super) fn write_status(worker_dir: &Path, body: &[u8]) -> Result<(), String> {
    let temporary = worker_dir.join(format!(".status-{}.tmp", uuid::Uuid::new_v4().simple()));
    let final_path = worker_dir.join("status.json");
    write_atomic(worker_dir, &temporary, &final_path, body)
}

fn write_atomic(
    directory: &Path,
    temporary: &Path,
    final_path: &Path,
    body: &[u8],
) -> Result<(), String> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(temporary)
        .map_err(|error| error.to_string())?;
    let result = (|| {
        file.write_all(body).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        fs::rename(temporary, final_path).map_err(|error| error.to_string())?;
        sync_directory(directory);
        Ok(())
    })();
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

pub(super) fn wait_for_reply(
    worker_dir: &Path,
    id: &str,
    deadline: Duration,
) -> Result<Vec<u8>, String> {
    let path = worker_dir.join("inbox").join(format!("{id}.json"));
    let expires_at = Instant::now() + deadline;
    loop {
        match fs::metadata(&path) {
            Ok(metadata) => {
                if metadata.len() > MAX_REPLY_BYTES {
                    let _ = fs::remove_file(&path);
                    return Err("the daemon reply is too large".to_owned());
                }
                let reply = fs::read(&path).map_err(|error| error.to_string())?;
                fs::remove_file(&path).map_err(|error| error.to_string())?;
                return Ok(reply);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        if Instant::now() >= expires_at {
            return Err("timed out waiting for the daemon reply".to_owned());
        }
        thread::sleep(POLL_INTERVAL.min(expires_at.saturating_duration_since(Instant::now())));
    }
}

fn sync_directory(directory: &Path) {
    // Directory fsync is supported on the packaged Unix hosts. A failed sync
    // does not turn a completed rename into a client-visible false failure.
    #[cfg(unix)]
    {
        let _ = File::open(directory).and_then(|file| file.sync_all());
    }
}

#[cfg(test)]
pub(super) fn inbox_path(worker_dir: &Path, id: &str) -> PathBuf {
    worker_dir.join("inbox").join(format!("{id}.json"))
}
