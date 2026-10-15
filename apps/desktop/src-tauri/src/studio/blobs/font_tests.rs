//! Accepted font-file ownership conformance, not fabricated account/Wry integration.
#[path = "font_tests/fixture.rs"]
mod fixture;
use crate::studio::deadline::Deadline;
use fixture::Fixture;
use serde_json::Value;
use std::fs;
use std::sync::Arc;

#[tokio::test]
async fn pre_project_font_manifest_uses_the_owned_native_directory_and_original_ticket() {
    let fixture = Fixture::new().await;
    let id = fixture.font().await;
    fixture.until(|| fixture.frames().len() == 1).await;
    let frame = fixture.frames().remove(0);
    assert_eq!(frame["id"], id);
    assert_eq!(frame["op"], "fonts.set");
    assert_eq!(
        frame["args"]["fontDir"].as_str(),
        fixture.fonts.directory.to_str()
    );
    let marker = &frame["args"]["manifest"];
    assert!(marker["bytes"].as_u64().unwrap() > 4 * 1024 * 1024);
    let file = marker["file"].as_str().unwrap();
    assert!(crate::studio::exchange_marker::uuid_name(file));
    let bytes = fs::read(fixture.fonts.directory.join(file)).unwrap();
    assert_eq!(
        crate::studio::exchange_marker::digest(&bytes),
        marker["sha256"]
    );
    let manifest: Value = serde_json::from_slice(&bytes).unwrap();
    assert!(manifest.get("fontDir").is_none());
    assert_eq!(manifest["families"].as_array().unwrap().len(), 6000);
    {
        let rows = fixture.exchange.records.lock().unwrap();
        let row = rows.get(file).unwrap();
        assert!(row.project.is_none());
        assert!(Arc::ptr_eq(row.fonts.as_ref().unwrap(), &fixture.fonts));
        assert!(Arc::ptr_eq(&row.connection, &fixture.connection));
    }
    fixture.release(id).await;
    fixture
        .until(|| fixture.exchange.capacity.available_permits() == 16)
        .await;
    assert!(!fixture.fonts.directory.join(file).exists());
    fixture.close().await;
}

#[tokio::test]
async fn font_and_project_files_share_exactly_sixteen_accepted_slots() {
    let fixture = Fixture::new().await;
    let mut ids = Vec::new();
    for _ in 0..8 {
        ids.push(fixture.font().await);
        ids.push(fixture.ordinary().await);
    }
    fixture.until(|| fixture.frames().len() == 16).await;
    assert_eq!(fixture.exchange.capacity.available_permits(), 0);
    assert_eq!(fixture.exchange.records.lock().unwrap().len(), 16);
    let refused = fixture
        .exchange
        .send_font_manifest(
            fixture.fonts.clone(),
            fixture.connection.clone(),
            9999,
            fixture.font_manifest(),
            Deadline::command(),
            fixture.io.clone(),
        )
        .await;
    assert_eq!(refused.err().unwrap().code, "busy");
    fixture.release(ids[0]).await;
    fixture
        .until(|| fixture.exchange.capacity.available_permits() == 1)
        .await;
    assert_eq!(fixture.exchange.records.lock().unwrap().len(), 15);
    fixture.release_all().await;
    assert_eq!(fixture.io.available_permits(), 16);
    assert_eq!(fs::read_dir(&fixture.fonts.directory).unwrap().count(), 0);
    fixture.close().await;
}

#[tokio::test]
async fn logical_epoch_fence_keeps_the_exact_accepted_font_owner_until_physical_exit() {
    let fixture = Fixture::new().await;
    fixture.font().await;
    fixture.until(|| fixture.frames().len() == 1).await;
    let frame = fixture.frames().remove(0);
    let file = frame["args"]["manifest"]["file"].as_str().unwrap();
    let captured = fixture.host.capture_current().unwrap();
    fixture.host.fence(2, false);
    assert!(fixture
        .host
        .current_connection(1, captured.generation)
        .is_none());
    assert!(Arc::ptr_eq(&captured, &fixture.connection));
    assert!(fixture.host.generation() != captured.generation);
    assert!(!captured.has_exited());
    assert_eq!(fixture.exchange.capacity.available_permits(), 15);
    assert!(fixture.fonts.directory.join(file).is_file());
    assert_eq!(fixture.exchange.records.lock().unwrap().len(), 1);
    fixture.close().await;
    assert!(!fixture.fonts.directory.join(file).exists());
    assert_eq!(fixture.exchange.records.lock().unwrap().len(), 0);
}
