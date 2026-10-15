//! TEST-ONLY owner of one disposable child host and its temp root (declared `#[cfg(test)]` in host/mod.rs).
//! Ownership rules, copied from the production `Connection` semantics (`spawn_retained`, `fail`, `shutdown`,
//! `wait_for_exit`, `has_exited`):
//!  - the root directory exists and is owned by this guard BEFORE any child is spawned;
//!  - `start` registers the connection with the guard through `spawn_retained`'s retain callback BEFORE
//!    readiness is awaited, so a spawn/ready failure or panic still reaches `Drop`;
//!  - `finish` awaits the actual bounded physical exit (`shutdown` then `wait_for_exit`) and fails the test if
//!    the child did not exit; it never claims a signal settled;
//!  - `Drop` (synchronous) issues `fail`, then polls the existing non-blocking `has_exited()` for at most 5 s.
//!    Only a CONFIRMED exit removes the root; on uncertain exit the temp dir is retained and reported, never
//!    deleted under a possibly live child. Connection's own Drop additionally stops its process.
//!
//! Tests using it must be `#[tokio::test(flavor = "multi_thread", worker_threads = 2)]` because Drop blocks
//! briefly and the runtime must stay free to run the connection's own tasks.
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::{errors, paths, Connection, EventSink};

pub(crate) struct Child {
    root: PathBuf,
    slot: Arc<Mutex<Option<Arc<Connection>>>>,
}

impl Child {
    /// `cases` is a JS object literal body mapping request op names to `(id)=>...` handlers; `fail(id,code,details)`
    /// and `ok(id,value)` helpers are in scope. `engine` must equal the connection's pinned ENGINE constant.
    pub(crate) fn new(engine: &str, cases: &str) -> Self {
        let root = std::env::temp_dir().join(format!("studio-child-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let guard = Self {
            root,
            slot: Arc::new(Mutex::new(None)),
        };
        let script = format!(
            r#"
import readline from 'node:readline';
console.log(JSON.stringify({{t:'ready',v:1,engine:{engine:?},pid:process.pid}}));
const fail=(id,code,details)=>console.log(JSON.stringify({{t:'res',id,ok:false,
  error:{{code,message:'raw host text',retryable:code==='busy',...(details===undefined?{{}}:{{details}})}}}}));
const ok=(id,value)=>console.log(JSON.stringify({{t:'res',id,ok:true,value}}));
const cases={{{cases}}};
readline.createInterface({{input:process.stdin}}).on('line', line=>{{
 const f=JSON.parse(line);
 if(f.t==='ping') console.log(JSON.stringify({{t:'pong',n:f.n}}));
 else if(f.t==='shutdown') process.exit(0);
 else if(f.t==='req') cases[f.op](f.id);
}});
"#
        );
        fs::write(guard.root.join("host.mjs"), script).unwrap();
        guard
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// Spawns the child, registers it for cleanup immediately, then awaits readiness (4 s bound).
    pub(crate) async fn start(&self) -> Arc<Connection> {
        let mut launch = paths::resolve().unwrap();
        launch.arguments = vec![self.root.join("host.mjs").into_os_string()];
        launch.directory = self.root.clone();
        let events: EventSink = Arc::new(|_, _| {});
        let slot = self.slot.clone();
        let (connection, ready) =
            Connection::spawn_retained(launch, 1, events, move |connection| {
                *slot.lock().unwrap_or_else(|error| error.into_inner()) = Some(connection.clone());
            })
            .unwrap();
        tokio::time::timeout(Duration::from_secs(4), ready)
            .await
            .expect("child readiness is bounded")
            .unwrap()
            .unwrap();
        connection
    }

    /// Explicit finish: bounded shutdown plus bounded confirmation of the physical exit.
    pub(crate) async fn finish(&self, connection: &Arc<Connection>) {
        connection.shutdown(Duration::from_secs(1)).await;
        assert!(
            connection.wait_for_exit(Duration::from_secs(3)).await,
            "the child host did not physically exit"
        );
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        let connection = self
            .slot
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        if let Some(connection) = connection {
            connection.fail(errors::unavailable());
            let until = Instant::now() + Duration::from_secs(5);
            while !connection.has_exited() && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(10));
            }
            if !connection.has_exited() {
                eprintln!(
                    "[test] child exit unconfirmed; temp dir retained: {}",
                    self.root.display()
                );
                return; // owned temp stays tracked: never delete under a possibly live child
            }
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}
