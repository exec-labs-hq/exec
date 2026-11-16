//! Large full indexes must fail explicitly without losing socket framing.
use crate::support::note_reads;
use exec_memory_protocol::{
    frames::{read_frame, write_frame},
    *,
};
use exec_memoryd::{
    health::HealthTracker,
    server::{dispatch::dispatch_op, run_query_server},
    shutdown::ShutdownSignal,
};
use std::{fs, sync::Arc, time::Duration};
use tokio::net::UnixStream;

#[tokio::test]
async fn combined_full_indexes_over_frame_budget_return_a_typed_error_and_keep_the_connection() {
    let (_root, db, checkout, project, personal) = note_reads::fixture();
    // Parallel fixtures can evict an unowned store and its old read tokens. Hold the active store
    // through bulk generation and read templates by id; this test exercises framing, not tokens.
    let store = db
        .with_writer(|conn| exec_memoryd::db::note_access::store(conn))
        .unwrap();
    let lanes = [
        store
            .project_lane(std::path::Path::new(&checkout.root_path))
            .unwrap(),
        store.personal_lane().unwrap(),
    ];
    for (memory, lane) in [&project, &personal].into_iter().zip(lanes) {
        let mut template = store.get(&lane, &memory.id).unwrap().note;
        template.title = "🧠".repeat(80);
        template.applies_when = Some("🧠".repeat(200));
        template.labels = (b'a'..=b'd')
            .map(|c| char::from(c).to_string().repeat(32))
            .collect();
        let lane = std::path::Path::new(memory.path.as_ref().unwrap())
            .parent()
            .unwrap();
        for _ in 0..2000 {
            template.id = format!("mem_{}", uuid::Uuid::new_v4());
            fs::write(
                lane.join(template.filename()),
                exec_memoryd::notes::render(&template).unwrap(),
            )
            .unwrap();
        }
    }
    let owner_token = uuid::Uuid::new_v4().to_string();
    let health = Arc::new(HealthTracker::new().with_owner_token(Some(owner_token.clone())));
    let op = MemoryOp::NotesOverview {
        scope: RetrievalScope::All,
        project_id: None,
        checkout: Some(checkout),
    };
    let result = dispatch_op(&db, &health, op.clone()).await.unwrap();
    let MemoryResult::NotesOverview(overview) = &result else {
        panic!("expected overview")
    };
    for index in [&overview.personal_index, &overview.project_index] {
        assert!(index.as_ref().unwrap().text.len() < MAX_FRAME_BYTES as usize);
    }
    assert!(
        serde_json::to_vec(&MemoryResponse {
            request_id: "large-overview".into(),
            result: Ok(result)
        })
        .unwrap()
        .len()
            > MAX_FRAME_BYTES as usize
    );

    let sockets = tempfile::Builder::new()
        .prefix("nb-")
        .tempdir_in("/tmp")
        .unwrap();
    let socket = sockets.path().join("memory.sock");
    let shutdown = ShutdownSignal::new();
    let server = tokio::spawn({
        let socket = socket.clone();
        let shutdown = shutdown.clone();
        async move {
            run_query_server(&socket, db, health, shutdown)
                .await
                .unwrap()
        }
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while !socket.exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    let mut stream = UnixStream::connect(&socket).await.unwrap();
    let response = exchange(&mut stream, "large-overview", op).await;
    assert_eq!(response.request_id, "large-overview");
    assert!(
        matches!(response.result, Err(MemoryProtocolError::FrameTooLarge(_))),
        "{response:?}"
    );
    let healthy = exchange(&mut stream, "still-connected", MemoryOp::Health).await;
    assert_eq!(healthy.request_id, "still-connected");
    assert_eq!(
        healthy.result,
        Ok(MemoryResult::Health(ServiceHealth::Ready))
    );
    for (supplied, allowed) in [
        (owner_token.as_str(), true),
        ("another-child", false),
        ("", false),
    ] {
        let owned = exchange(
            &mut stream,
            "owned-health",
            MemoryOp::OwnedHealth {
                owner_token: supplied.into(),
            },
        )
        .await;
        if allowed {
            assert_eq!(owned.result, Ok(MemoryResult::Health(ServiceHealth::Ready)));
        } else {
            assert!(matches!(
                owned.result,
                Err(MemoryProtocolError::Unauthorized(_))
            ));
        }
        let serialized = serde_json::to_string(&owned).unwrap();
        assert!(!serialized.contains(&owner_token));
        assert!(!serialized.contains("owner_token"));
    }
    shutdown.shutdown();
    server.await.unwrap();
}

async fn exchange(stream: &mut UnixStream, id: &str, op: MemoryOp) -> MemoryResponse {
    let request = MemoryRequest {
        version: MEMORY_PROTOCOL_VERSION,
        request_id: id.into(),
        deadline_ms: 10_000,
        op,
    };
    write_frame(stream, &serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let bytes = tokio::time::timeout(Duration::from_secs(10), read_frame(stream))
        .await
        .unwrap()
        .expect("a response must preserve framing instead of disconnecting");
    serde_json::from_slice(&bytes).unwrap()
}
