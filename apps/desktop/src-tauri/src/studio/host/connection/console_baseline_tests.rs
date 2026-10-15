//! BASELINE-COMPATIBLE control: uses ONLY names that exist in the unchanged production source
//! (`Connection::spawn_retained/call/shutdown/wait_for_exit/has_exited/fail`, `errors::busy`). Register next to
//! `tests` with `#[cfg(test)] mod console_baseline_tests;` on a BASELINE copy first to record the genuine old
//! mapping, then keep it unchanged after the seam. It asserts existing behavior only and invents no failing stub.
//! The child and temp root are owned by a local RAII guard registered BEFORE spawn/ready (via the existing
//! `spawn_retained` retain callback); the test awaits the actual bounded physical exit; Drop retains the temp
//! dir if exit is unconfirmed. (Self-contained so it does not depend on the new `host::test_child` helper.)
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use super::*;
use crate::studio::host::errors;

struct Guard {
    root: PathBuf,
    slot: Arc<Mutex<Option<Arc<Connection>>>>,
}
impl Drop for Guard {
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
                return;
            }
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn console_path_maps_a_host_busy_with_details_to_the_canonical_bare_busy() {
    let root =
        std::env::temp_dir().join(format!("studio-console-baseline-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&root).unwrap();
    let guard = Guard {
        root: root.clone(),
        slot: Arc::new(Mutex::new(None)),
    };
    let script = root.join("host.mjs");
    fs::write(
        &script,
        format!(
            r#"
import readline from 'node:readline';
console.log(JSON.stringify({{t:'ready',v:1,engine:{engine:?},pid:process.pid}}));
const busy=(id,details)=>console.log(JSON.stringify({{t:'res',id,ok:false,
  error:{{code:'busy',message:'raw host text',retryable:true,...(details?{{details}}:{{}})}}}}));
readline.createInterface({{input:process.stdin}}).on('line', line=>{{
 const f=JSON.parse(line);
 if(f.t==='ping') console.log(JSON.stringify({{t:'pong',n:f.n}}));
 else if(f.t==='shutdown') process.exit(0);
 else if(f.t==='req') busy(f.id, f.op==='page'?{{holder:'agent:run-1',scope:{{page:'0:1'}}}}:undefined);
}});
"#,
            engine = ENGINE
        ),
    )
    .unwrap();
    let launch = Launch {
        program: super::super::paths::resolve().unwrap().program,
        arguments: vec![script.into_os_string()],
        directory: root,
    };
    let events: EventSink = Arc::new(|_, _| {});
    let slot = guard.slot.clone();
    let (connection, ready) = Connection::spawn_retained(launch, 1, events, move |connection| {
        *slot.lock().unwrap_or_else(|error| error.into_inner()) = Some(connection.clone());
    })
    .unwrap();
    tokio::time::timeout(Duration::from_secs(4), ready)
        .await
        .expect("readiness is bounded")
        .unwrap()
        .unwrap();
    let detailed = connection
        .call(1, "page", json!({}), Duration::from_secs(2))
        .await
        .unwrap_err();
    let plain = connection
        .call(2, "plain", json!({}), Duration::from_secs(2))
        .await
        .unwrap_err();
    assert_eq!(detailed, errors::busy());
    assert_eq!(
        serde_json::to_string(&detailed).unwrap(),
        serde_json::to_string(&plain).unwrap()
    );
    let wire = serde_json::to_string(&detailed).unwrap();
    assert!(
        !wire.contains("holder")
            && !wire.contains("agent:run-1")
            && !wire.contains("raw host text"),
        "{wire}"
    );
    connection.shutdown(Duration::from_secs(1)).await;
    assert!(
        connection.wait_for_exit(Duration::from_secs(3)).await,
        "the child host did not physically exit"
    );
}
