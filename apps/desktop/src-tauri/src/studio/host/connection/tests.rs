use std::fs;
use std::path::PathBuf;

use super::*;
use crate::studio::{deadline::Deadline, host_bridge::HostBridge};

struct Fixture {
    directory: PathBuf,
    launch: Launch,
}
impl Fixture {
    fn new(engine: &str) -> Self {
        let directory =
            std::env::temp_dir().join(format!("studio-host-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&directory).unwrap();
        let script = directory.join("host.mjs");
        fs::write(
            &script,
            format!(
                r#"
import readline from 'node:readline';
import fs from 'node:fs';
console.log(JSON.stringify({{t:'ready',v:1,engine:{engine:?},pid:process.pid}}));
readline.createInterface({{input:process.stdin}}).on('line', line=>{{
 const f=JSON.parse(line);
 if(f.t==='ping') console.log(JSON.stringify({{t:'pong',n:f.n}}));
 else if(f.t==='shutdown') process.exit(0);
 else if(f.t==='req') {{
  fs.appendFileSync('attempts',f.op+'\n');
  if(f.op==='die') process.exit(3);
  if(f.op==='hang') return;
  console.log(JSON.stringify({{t:'res',id:f.id,ok:true,value:f.args}}));
 }}
}});
"#
            ),
        )
        .unwrap();
        let launch = Launch {
            program: super::super::paths::resolve().unwrap().program,
            arguments: vec![script.into_os_string()],
            directory: directory.clone(),
        };
        Self { directory, launch }
    }
    fn attempts(&self) -> String {
        fs::read_to_string(self.directory.join("attempts")).unwrap_or_default()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

fn events() -> EventSink {
    Arc::new(|_, _| {})
}

#[tokio::test]
async fn pinned_ready_round_trip_and_shutdown_reap_the_child() {
    let f = Fixture::new(ENGINE);
    let (connection, ready) = Connection::spawn(f.launch.clone(), 1, events()).unwrap();
    tokio::time::timeout(Duration::from_secs(2), ready)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(
        connection
            .call(1, "echo", json!({"value":7}), Duration::from_secs(1))
            .await
            .unwrap(),
        json!({"value":7})
    );
    connection.shutdown(Duration::from_secs(1)).await;
    assert!(!connection.alive.load(Ordering::Acquire));
    assert_eq!(f.attempts(), "echo\n");
    assert_eq!(unsafe { libc::kill(connection.process.pid as i32, 0) }, -1);
}

#[tokio::test]
async fn mismatched_ready_pin_refuses_requests() {
    let f = Fixture::new("wrong");
    let (connection, ready) = Connection::spawn(f.launch.clone(), 1, events()).unwrap();
    assert!(tokio::time::timeout(Duration::from_secs(2), ready)
        .await
        .unwrap()
        .unwrap()
        .is_err());
    connection.process.wait(Duration::from_secs(1)).await;
    assert!(connection
        .call(1, "echo", json!({}), Duration::from_secs(1))
        .await
        .is_err());
    assert!(f.attempts().is_empty());
}

#[tokio::test]
async fn unknown_mutation_is_not_replayed_when_a_new_host_starts() {
    let f = Fixture::new(ENGINE);
    let host = HostBridge::new(Ok(f.launch.clone()), 1, events());
    let previous = host.ensure(1, Deadline::command()).await.unwrap();
    let failed = host
        .call(1, "die", json!({}), Deadline::command())
        .await
        .is_err();
    let generation = host.generation();
    // Disconnection is not physical exit; recovery cannot replace a stopping child.
    let previous_exited = previous.wait_for_exit(Duration::from_secs(1)).await;
    let fresh = if previous_exited {
        host.call(1, "echo", json!({"fresh":true}), Deadline::command())
            .await
    } else {
        Err(errors::unavailable())
    };
    let restarted_generation = host.generation();
    let replacement = host.capture_current();
    // Cleanup and prove actual exit before any behavioral assertion can panic.
    host.fence(1, true);
    host.shutdown(Duration::from_secs(1)).await;
    let replacement_exited = match replacement {
        Some(connection) => connection.wait_for_exit(Duration::from_secs(1)).await,
        None => previous.has_exited(),
    };
    assert!(failed);
    assert!(previous_exited);
    assert!(replacement_exited);
    assert_eq!(fresh.unwrap(), json!({"fresh":true}));
    assert!(restarted_generation > generation);
    assert_eq!(f.attempts(), "die\necho\n");
}

#[tokio::test]
async fn expired_request_stops_its_owner_and_fails_all_pending() {
    let f = Fixture::new(ENGINE);
    let (connection, ready) = Connection::spawn(f.launch.clone(), 1, events()).unwrap();
    ready.await.unwrap().unwrap();
    let first = connection.call(1, "hang", json!({}), Duration::from_millis(40));
    let other = connection.call(2, "hang", json!({}), Duration::from_secs(2));
    let (first, other) = tokio::join!(first, other);
    assert_eq!(first.unwrap_err().code, "timeout");
    assert!(other.is_err());
    connection.process.wait(Duration::from_secs(1)).await;
    assert_eq!(unsafe { libc::kill(connection.process.pid as i32, 0) }, -1);
}

#[tokio::test]
async fn oversized_unsent_requests_do_not_consume_request_capacity() {
    let f = Fixture::new(ENGINE);
    let (connection, ready) = Connection::spawn(f.launch.clone(), 1, events()).unwrap();
    ready.await.unwrap().unwrap();
    let oversized = json!({"payload":"a".repeat(framing::MAX_LINE_BYTES)});
    assert_eq!(
        connection
            .call(1, "echo", oversized, Duration::from_secs(1))
            .await
            .unwrap_err()
            .code,
        "too_large"
    );
    assert_eq!(connection.pending.count(), 0);
    connection.shutdown(Duration::from_secs(1)).await;
}
