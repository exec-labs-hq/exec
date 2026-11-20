//! Actual production Host + durable canvas files; no invented protocol operation.
use std::fs;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::{super::Project, admit};
use crate::studio::{
    authority::Grant,
    blobs::BlobExchange,
    deadline::Deadline,
    host::{errors, paths, Connection, EventSink},
    manifest,
};

struct Fixture {
    root: std::path::PathBuf,
    connection: Option<Arc<Connection>>,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("studio-exchange-canvases-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self {
            root: root.canonicalize().unwrap(),
            connection: None,
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if let Some(connection) = &self.connection {
            connection.fail(errors::unavailable());
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[tokio::test]
async fn thirteen_sequential_real_canvases_reuse_exchange_and_native_idle_capacity() {
    let mut fixture = Fixture::new();
    let launch = paths::resolve().unwrap();
    let program = launch.program.clone();
    let studio_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .unwrap()
        .join("packages/studio");
    let (events, mut received) = tokio::sync::mpsc::channel::<Value>(128);
    let sink: EventSink = Arc::new(move |_, event| {
        events.try_send(event).unwrap();
    });
    let (connection, ready) = Connection::spawn(launch, 1, sink).unwrap();
    fixture.connection = Some(connection.clone());
    tokio::time::timeout(Duration::from_secs(4), ready)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let blobs = fixture.root.join("blobs");
    let fonts = fixture.root.join("fonts");
    fs::create_dir(&blobs).unwrap();
    fs::create_dir(&fonts).unwrap();
    connection
        .call(
            1,
            "fonts.set",
            json!({"fontDir":fonts,"families":[],"files":[]}),
            Duration::from_secs(30),
        )
        .await
        .unwrap();
    let io = Arc::new(tokio::sync::Semaphore::new(16));
    let exchange = BlobExchange::new(io.clone());
    let projects = Mutex::new(std::collections::HashMap::new());
    let sequence = AtomicU64::new(0);
    let mut id = 2;
    for index in 0..13 {
        let directory = fixture.root.join(format!("canvas-{index}"));
        let wiring = fixture.root.join(format!("wiring-{index}"));
        fs::create_dir(&directory).unwrap();
        fs::create_dir(&wiring).unwrap();
        let created = connection
            .call(
                id,
                "project.create",
                json!({"projectDir":directory,"title":format!("Canvas {index}")}),
                Duration::from_secs(30),
            )
            .await
            .unwrap();
        id += 1;
        let manifest = manifest::read(&directory).unwrap();
        assert_eq!(created["projectId"], manifest.id);
        let project = Arc::new(Project {
            id: manifest.id.clone(),
            slug: format!("canvas-{index}"),
            root: crate::studio::files::Root::Saved,
            directory: directory.clone(),
            wiring_dir: wiring.clone(),
            blob_dir: blobs.clone(),
            grant: Grant {
                read_only: false,
                thread_id: "thread-fixture".into(),
                actor: "person:test".into(),
                local_epoch: 1,
                account_epoch: 1,
                worktree: fixture.root.clone(),
                roots: vec![fixture.root.to_string_lossy().into_owned()],
            },
            generation: AtomicU64::new(1),
            clients: Mutex::new(Default::default()),
            saved_hashes: Mutex::new(Default::default()),
            media: Mutex::new(Default::default()),
            active_generations: AtomicUsize::new(0),
            timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
            runs: Mutex::new(Default::default()),
            touched: Mutex::new(Instant::now()),
            watcher: Mutex::new(None),
        });
        let admitted = admit(&mut projects.lock().unwrap(), project).unwrap();
        let client = format!("client-{index}");
        admitted
            .bind_client(&client, 1, connection.clone())
            .unwrap();
        let opened = connection
            .call(
                id,
                "project.open",
                json!({"projectDir":directory,"wiringDir":wiring,
            "blobDir":blobs,"clientId":client,"actor":"person:test"}),
                Duration::from_secs(30),
            )
            .await
            .unwrap();
        id += 1;
        let opened = exchange
            .receive(
                admitted.clone(),
                connection.clone(),
                opened,
                Deadline::command(),
                io.clone(),
            )
            .await
            .unwrap();
        let input = fixture.root.join("opened.json");
        let output = fixture.root.join("large-update.txt");
        let script = fixture.root.join("large-update.mjs");
        fs::write(&input, serde_json::to_vec(&opened).unwrap()).unwrap();
        fs::write(&script, include_str!("exchange_large_update.mjs")).unwrap();
        let mut child = tokio::process::Command::new(&program)
            .args([
                script.as_os_str(),
                studio_root.as_os_str(),
                input.as_os_str(),
                output.as_os_str(),
            ])
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let result = tokio::time::timeout(Duration::from_secs(30), child.wait()).await;
        match result {
            Ok(status) => assert!(status.unwrap().success()),
            Err(_) => {
                child.start_kill().unwrap();
                tokio::time::timeout(Duration::from_secs(4), child.wait())
                    .await
                    .unwrap()
                    .unwrap();
                panic!("large-update fixture exceeded its finite process deadline");
            }
        }
        let update = fs::read_to_string(output).unwrap();
        assert!(update.len() > 4 * 1024 * 1024);
        let args = json!({"projectId":admitted.id,"clientId":client,"update":update,
            "origin":{"actor":"person:test","label":"Large fixture"}});
        let prepared = exchange
            .send(
                admitted.clone(),
                connection.clone(),
                crate::studio::blobs::SendRequest {
                    request_id: id,
                    operation: "sync.push",
                    value: args,
                },
                Deadline::command(),
                io.clone(),
            )
            .await
            .unwrap();
        id += 1;
        assert!(
            prepared.file.is_some(),
            "each real canvas must cross the file boundary"
        );
        let result = prepared.dispatch().unwrap().wait().await.unwrap();
        assert!(result["history"]["canUndo"].as_bool().unwrap());
        // Consume the actual large sync event too, so the Host outgoing pool is reusable.
        tokio::time::timeout(Duration::from_secs(5), async {
            let mut synced = false;
            let mut saved = false;
            loop {
                let event = received.recv().await.unwrap();
                if event["name"] == "sync.update" {
                    let data = exchange
                        .receive(
                            admitted.clone(),
                            connection.clone(),
                            event["data"].clone(),
                            Deadline::command(),
                            io.clone(),
                        )
                        .await
                        .unwrap();
                    assert_eq!(data["projectId"], admitted.id);
                    synced = true;
                }
                if event["name"] == "project.saved" && event["data"]["projectId"] == admitted.id {
                    saved = true;
                }
                if synced && saved {
                    break;
                }
            }
        })
        .await
        .unwrap();
        admitted.retire_client(&client, &sequence).unwrap();
        let mut close = connection
            .request(
                id,
                "project.close",
                json!({"projectId":admitted.id,"clientId":client}),
                Duration::from_secs(30),
            )
            .unwrap();
        id += 1;
        let settled = close.settle().await;
        assert!(settled.confirmed);
        assert_eq!(settled.result.unwrap(), json!({}));
        admitted.clients.lock().unwrap().remove(&client);
        let disk: Value =
            serde_json::from_slice(&fs::read(directory.join("canvas.json")).unwrap()).unwrap();
        assert_eq!(
            disk["settings"]["params"]["image"]["fixtureA"]
                .as_str()
                .unwrap()
                .len(),
            900000
        );
        assert!(projects.lock().unwrap().len() <= 12);
    }
    assert_eq!(projects.lock().unwrap().len(), 12);
    tokio::time::timeout(Duration::from_secs(2), async {
        while exchange.capacity.available_permits() != 16 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(fs::read_dir(&blobs).unwrap().count(), 0);
    connection.shutdown(Duration::from_secs(2)).await;
    assert!(connection.has_exited());
    assert_eq!(io.available_permits(), 16);
    assert_eq!(connection.generation, 1);
    assert_eq!(sequence.load(Ordering::Acquire), 13);
}
