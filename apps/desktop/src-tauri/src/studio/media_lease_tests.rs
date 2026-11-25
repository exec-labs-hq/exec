//! Security and lifecycle tests for `MediaLeaseTable` (SL04).
use super::*;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use tauri::http::StatusCode;

use crate::studio::{authority::Grant, files::Root, manifest, state::Project};

fn hex_hash(index: u8) -> String {
    format!("{index:02x}").repeat(20)
}

fn make_project(
    id: &str,
    epoch: u64,
    generation: u64,
    hashes: &[(&str, manifest::MediaKind, &str)],
) -> Arc<Project> {
    let dir = PathBuf::from(format!("/tmp/studio-lease-{id}"));
    let mut media_map = HashMap::new();
    for (hash, kind, ext) in hashes {
        let (width, height, mime) = match kind {
            manifest::MediaKind::Image => (640, 480, "image/png"),
            manifest::MediaKind::Video => (1920, 1080, "video/mp4"),
            manifest::MediaKind::Audio => (0, 0, "audio/mpeg"),
        };
        media_map.insert(
            (*hash).to_owned(),
            manifest::Media {
                hash: (*hash).to_owned(),
                ext: (*ext).to_owned(),
                mime: mime.to_owned(),
                bytes: 4096,
                width,
                height,
                source: "imported".to_owned(),
                kind: Some(*kind),
                duration_ms: Some(3000),
                fps: (*kind == manifest::MediaKind::Video).then_some(30.0),
                has_audio: Some(true),
                codec: None,
                rotation: None,
                vfr: None,
                bitrate_kbps: None,
            },
        );
    }
    Arc::new(Project {
        id: id.to_owned(),
        slug: "canvas".to_owned(),
        root: Root::Saved,
        directory: dir.clone(),
        wiring_dir: dir.clone(),
        blob_dir: dir.clone(),
        grant: Grant {
            thread_id: "thread-1".to_owned(),
            actor: "person:u1".to_owned(),
            local_epoch: epoch,
            account_epoch: 1,
            worktree: dir.clone(),
            roots: vec![dir.to_string_lossy().into_owned()],
            read_only: false,
        },
        generation: AtomicU64::new(generation),
        clients: Mutex::new(HashMap::new()),
        saved_hashes: Mutex::new(HashMap::new()),
        media: Mutex::new(media_map),
        active_generations: AtomicUsize::new(0),
        timeline_write: Arc::new(tokio::sync::Semaphore::new(1)),
        runs: Mutex::new(HashMap::new()),
        touched: Mutex::new(Instant::now()),
        watcher: Mutex::new(None),
    })
}

#[test]
fn lease_binds_to_project_hash_webview_and_rejects_cross_project_or_webview_use() {
    let (hash_a, hash_b) = (hex_hash(1), hex_hash(2));
    let project_a = make_project(
        "cp_aaaaaaaa-1111-2222-3333-444444444444",
        1,
        1,
        &[
            (&hash_a, manifest::MediaKind::Video, "mp4"),
            (&hash_b, manifest::MediaKind::Audio, "mp3"),
        ],
    );
    let project_b = make_project(
        "cp_bbbbbbbb-1111-2222-3333-444444444444",
        1,
        1,
        &[(&hash_a, manifest::MediaKind::Video, "mp4")],
    );
    let table = MediaLeaseTable::new();
    assert!(table.issue("auth", &project_a, &hash_a, 1).is_err());

    let (token_a, expires_ms) = table.issue("console", &project_a, &hash_a, 1).unwrap();
    assert_eq!(expires_ms, LEASE_EXPIRES_IN_MS);
    assert_eq!(token_a.len(), 64);

    let verified = table
        .verify("console", &project_a.id, &hash_a, &token_a, 1)
        .unwrap();
    assert!(verified.still_valid(1));

    for (label, pid, hash) in [
        ("console", project_b.id.as_str(), hash_a.as_str()),
        ("console", project_a.id.as_str(), hash_b.as_str()),
        ("canvas-popout-tab1", project_a.id.as_str(), hash_a.as_str()),
        ("auth", project_a.id.as_str(), hash_a.as_str()),
    ] {
        assert_eq!(
            table.verify(label, pid, hash, &token_a, 1).err(),
            Some(StatusCode::FORBIDDEN)
        );
    }
}

#[test]
fn lease_invalidates_immediately_on_generation_or_epoch_change_and_refuses_images() {
    let (vid_hash, img_hash) = (hex_hash(3), hex_hash(4));
    let project = make_project(
        "cp_cccccccc-1111-2222-3333-444444444444",
        7,
        3,
        &[
            (&vid_hash, manifest::MediaKind::Video, "mp4"),
            (&img_hash, manifest::MediaKind::Image, "png"),
        ],
    );
    let table = MediaLeaseTable::new();
    assert!(table.issue("console", &project, &img_hash, 7).is_err());
    assert!(table.issue("console", &project, &hex_hash(99), 7).is_err());

    let (token, _) = table.issue("console", &project, &vid_hash, 7).unwrap();
    let verified = table
        .verify("console", &project.id, &vid_hash, &token, 7)
        .unwrap();

    assert_eq!(
        table
            .verify("console", &project.id, &vid_hash, &token, 8)
            .err(),
        Some(StatusCode::FORBIDDEN)
    );
    assert!(!verified.still_valid(8));

    project.generation.store(4, Ordering::Release);
    assert!(!verified.still_valid(7));
    assert_eq!(
        table
            .verify("console", &project.id, &vid_hash, &token, 7)
            .err(),
        Some(StatusCode::FORBIDDEN)
    );
}

#[test]
fn lease_expires_lazily_after_60s_idle_without_timers_and_extends_on_reads() {
    let now_ms = Arc::new(AtomicU64::new(0));
    let clock_ms = now_ms.clone();
    let table = MediaLeaseTable::with_clock(
        Duration::from_secs(60),
        Arc::new(move || Duration::from_millis(clock_ms.load(Ordering::Acquire))),
    );
    let hash = hex_hash(5);
    let project = make_project(
        "cp_dddddddd-1111-2222-3333-444444444444",
        1,
        1,
        &[(&hash, manifest::MediaKind::Audio, "m4a")],
    );
    let (token, _) = table.issue("console", &project, &hash, 1).unwrap();

    now_ms.store(45_000, Ordering::Release);
    assert!(table
        .verify("console", &project.id, &hash, &token, 1)
        .is_ok());
    now_ms.store(104_999, Ordering::Release);
    assert!(table
        .verify("console", &project.id, &hash, &token, 1)
        .is_ok());

    now_ms.store(164_999, Ordering::Release);
    assert_eq!(
        table.verify("console", &project.id, &hash, &token, 1).err(),
        Some(StatusCode::FORBIDDEN)
    );
    assert_eq!(table.active_count(), 0);
}

#[test]
fn max_128_active_leases_renews_in_place_re_leases_after_expiry_and_evicts_oldest_idle() {
    let now_ms = Arc::new(AtomicU64::new(1_000));
    let clock_ms = now_ms.clone();
    let table = MediaLeaseTable::with_clock(
        Duration::from_secs(60),
        Arc::new(move || Duration::from_millis(clock_ms.load(Ordering::Acquire))),
    );
    let hashes: Vec<String> = (0..=(MAX_LEASES as u8)).map(hex_hash).collect();
    let specs: Vec<(&str, manifest::MediaKind, &str)> = hashes
        .iter()
        .map(|h| (h.as_str(), manifest::MediaKind::Video, "mp4"))
        .collect();
    let project_a = make_project("cp_eeeeeeee-1111-2222-3333-444444444444", 1, 1, &specs);
    let project_b = make_project("cp_ffffffff-1111-2222-3333-444444444444", 1, 1, &specs[..1]);

    let mut tokens = Vec::new();
    for (idx, hash) in hashes[..MAX_LEASES].iter().enumerate() {
        now_ms.store(1_000 + (idx as u64) * 10, Ordering::Release);
        tokens.push(table.issue("console", &project_a, hash, 1).unwrap().0);
    }
    assert_eq!(table.active_count(), MAX_LEASES);

    // Renewal of an active lease keeps the same token and extends TTL without poisoning streams.
    now_ms.store(3_000, Ordering::Release);
    let (renewed_0, _) = table.issue("console", &project_a, &hashes[0], 1).unwrap();
    assert_eq!(renewed_0, tokens[0]);
    assert_eq!(table.active_count(), MAX_LEASES);

    // Issuing the 129th distinct hash evicts the oldest untouched hash (`hashes[1]`).
    now_ms.store(3_010, Ordering::Release);
    let (token_overflow, _) = table
        .issue("console", &project_a, &hashes[MAX_LEASES], 1)
        .unwrap();
    assert_eq!(table.active_count(), MAX_LEASES);
    assert_eq!(
        table
            .verify("console", &project_a.id, &hashes[1], &tokens[1], 1)
            .err(),
        Some(StatusCode::FORBIDDEN)
    );
    assert!(table
        .verify("console", &project_a.id, &hashes[0], &tokens[0], 1)
        .is_ok());
    assert!(table
        .verify(
            "console",
            &project_a.id,
            &hashes[MAX_LEASES],
            &token_overflow,
            1
        )
        .is_ok());

    // Keep `hashes[0]` warm while letting `hashes[MAX_LEASES]` expire, then re-lease cleanly.
    now_ms.store(50_000, Ordering::Release);
    assert!(table
        .verify("console", &project_a.id, &hashes[0], &tokens[0], 1)
        .is_ok());
    now_ms.store(64_000, Ordering::Release);
    let (token_released, _) = table
        .issue("console", &project_a, &hashes[MAX_LEASES], 1)
        .unwrap();
    assert_ne!(token_released, token_overflow);
    assert!(table
        .verify("console", &project_a.id, &hashes[0], &tokens[0], 1)
        .is_ok());

    let (token_b, _) = table.issue("console", &project_b, &hashes[0], 1).unwrap();
    let in_flight_a = table
        .verify(
            "console",
            &project_a.id,
            &hashes[MAX_LEASES],
            &token_released,
            1,
        )
        .unwrap();
    table.revoke_project(&project_a.id);
    assert!(!in_flight_a.still_valid(1));
    assert!(table
        .verify(
            "console",
            &project_a.id,
            &hashes[MAX_LEASES],
            &token_released,
            1
        )
        .is_err());
    assert!(table
        .verify("console", &project_b.id, &hashes[0], &token_b, 1)
        .is_ok());

    table.revoke_all();
    assert_eq!(table.active_count(), 0);
    assert!(table
        .verify("console", &project_b.id, &hashes[0], &token_b, 1)
        .is_err());
}
