use std::os::unix::net::UnixListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

mod process;
mod server;
pub use process::{no_connection, Stub};
pub use server::Server;

pub const TOKEN: &str = "synthetic_canvas_capability_0123456789";
static NEXT: AtomicUsize = AtomicUsize::new(0);

pub struct Socket {
    pub path: PathBuf,
    pub listener: UnixListener,
}
impl Socket {
    pub fn new() -> Self {
        let path = PathBuf::from(format!(
            "/private/tmp/exec-scope-{}-{}.sock",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let listener = UnixListener::bind(&path).unwrap();
        listener.set_nonblocking(true).unwrap();
        Self { path, listener }
    }
}
impl Drop for Socket {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
