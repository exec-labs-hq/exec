//! 228-request replay, 4-player concurrency, queue bounds, and image parity tests (SL04).
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use tauri::http::{header, Request, StatusCode};

use super::{
    fast_path::{AvWorkerPool, LEASE_HEADER, MAX_AV_RESPONSE_BYTES},
    playback_mix_228::{FIXTURE_VIDEO_BYTES, PLAYBACK_MIX_228},
    replay_harness_test::ReplayHarness,
};
use crate::studio::manifest;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn replay_228_request_playback_mix_uses_one_auth_zero_503_and_2mib_cap() {
    assert_eq!(PLAYBACK_MIX_228.len(), 228);
    let harness = ReplayHarness::new();
    let video_bytes: Vec<u8> = (0..FIXTURE_VIDEO_BYTES).map(|i| (i % 251) as u8).collect();
    let hash = harness.install_blob(&video_bytes, manifest::MediaKind::Video, "mp4", "video/mp4");

    let token = harness.mint_lease("console", &hash);
    assert_eq!(harness.auth_calls.load(Ordering::Acquire), 1);

    let mut eight_byte_count = 0usize;
    let mut capped_2mib_count = 0usize;
    for range_spec in PLAYBACK_MIX_228 {
        let req = Request::builder()
            .uri(format!(
                "exec-studio://{}/{hash}.mp4?lease={token}",
                harness.project.id
            ))
            .method("GET")
            .header(header::RANGE, range_spec)
            .body(Vec::new())
            .unwrap();
        let resp = harness.handle_get("console", req).await;
        assert_ne!(
            resp.status(),
            StatusCode::SERVICE_UNAVAILABLE,
            "0 responses of 503 allowed"
        );
        assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
        let len = resp.body().len();
        assert!(
            len <= MAX_AV_RESPONSE_BYTES,
            "A/V range response must cap at 2 MiB"
        );
        if len == 8 {
            eight_byte_count += 1;
        }
        if len == MAX_AV_RESPONSE_BYTES {
            capped_2mib_count += 1;
        }
        let start: usize = range_spec
            .strip_prefix("bytes=")
            .unwrap()
            .split('-')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert_eq!(resp.body().as_slice(), &video_bytes[start..start + len]);
    }
    assert!(
        eight_byte_count >= 60,
        "fixture must exercise small 8-byte box reads"
    );
    assert!(
        capped_2mib_count >= 2,
        "fixture must exercise the 2 MiB response cap"
    );
    assert_eq!(harness.auth_calls.load(Ordering::Acquire), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn four_concurrent_players_replay_228_mix_with_zero_503_and_isolated_images() {
    let harness = Arc::new(ReplayHarness::new());
    let mut players = Vec::new();
    for idx in 0..4u8 {
        let bytes: Vec<u8> = (0..FIXTURE_VIDEO_BYTES)
            .map(|i| ((i + idx as usize) % 253) as u8)
            .collect();
        let hash = harness.install_blob(&bytes, manifest::MediaKind::Video, "mp4", "video/mp4");
        let token = harness.mint_lease("console", &hash);
        players.push((hash, token));
    }
    assert_eq!(harness.auth_calls.load(Ordering::Acquire), 4);

    let img_bytes = vec![7u8; 5 * 1024 * 1024];
    let img_hash = harness.install_blob(&img_bytes, manifest::MediaKind::Image, "png", "image/png");

    let mut handles = Vec::new();
    for (hash, token) in players {
        let h = harness.clone();
        handles.push(tokio::spawn(async move {
            for range_spec in PLAYBACK_MIX_228 {
                let req = Request::builder()
                    .uri(format!(
                        "exec-studio://{}/{hash}.mp4?lease={token}",
                        h.project.id
                    ))
                    .method("GET")
                    .header(header::RANGE, range_spec)
                    .body(Vec::new())
                    .unwrap();
                let resp = h.handle_get("console", req).await;
                assert_eq!(resp.status(), StatusCode::PARTIAL_CONTENT);
            }
        }));
    }
    for handle in handles {
        handle.await.unwrap();
    }
    assert_eq!(harness.auth_calls.load(Ordering::Acquire), 4);

    // Image keeps existing unleased path and 8 MiB cap (serves full 5 MiB in one 200 OK).
    let img_req = Request::builder()
        .uri(format!(
            "exec-studio://{}/{img_hash}.png",
            harness.project.id
        ))
        .method("GET")
        .body(Vec::new())
        .unwrap();
    let img_resp = harness.handle_get("console", img_req).await;
    assert_eq!(img_resp.status(), StatusCode::OK);
    assert_eq!(img_resp.body().len(), 5 * 1024 * 1024);
    assert_eq!(harness.auth_calls.load(Ordering::Acquire), 6);
}

#[tokio::test]
async fn av_worker_pool_queues_up_to_32_waiters_and_503s_only_on_overflow_or_timeout() {
    let pool = AvWorkerPool::with_limits(4, 32, Duration::from_millis(40));
    let mut held = Vec::new();
    for _ in 0..4 {
        held.push(pool.acquire().await.unwrap());
    }

    let mut waiters = Vec::new();
    for _ in 0..32 {
        let p = pool.clone();
        waiters.push(tokio::spawn(async move { p.acquire().await }));
    }
    tokio::task::yield_now().await;
    tokio::time::sleep(Duration::from_millis(5)).await;

    // 33rd waiter overflows the 32-waiter queue -> immediate 503.
    assert_eq!(
        pool.acquire().await.unwrap_err(),
        StatusCode::SERVICE_UNAVAILABLE
    );

    tokio::time::sleep(Duration::from_millis(50)).await;
    for waiter in waiters {
        assert_eq!(
            waiter.await.unwrap().unwrap_err(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    drop(held);
    let mut burst = Vec::new();
    for _ in 0..12 {
        let p = pool.clone();
        burst.push(tokio::spawn(async move {
            let permit = p.acquire().await?;
            tokio::time::sleep(Duration::from_millis(5)).await;
            drop(permit);
            Ok::<_, StatusCode>(())
        }));
    }
    for item in burst {
        assert!(item.await.unwrap().is_ok());
    }

    // Derived proxy-v1.mp4 via header lease also caps at 2 MiB; unleased A/V gets 403.
    let harness = ReplayHarness::new();
    let video = vec![3u8; FIXTURE_VIDEO_BYTES];
    let hash = harness.install_blob(&video, manifest::MediaKind::Video, "mp4", "video/mp4");
    let proxy_dir = harness.dir.join("media/derived").join(&hash);
    std::fs::create_dir_all(&proxy_dir).unwrap();
    std::fs::write(proxy_dir.join("proxy-v1.mp4"), &video).unwrap();

    let unleased = Request::builder()
        .uri(format!("exec-studio://{}/{hash}.mp4", harness.project.id))
        .method("GET")
        .body(Vec::new())
        .unwrap();
    assert_eq!(
        harness.handle_get("console", unleased).await.status(),
        StatusCode::FORBIDDEN
    );

    let token = harness.mint_lease("console", &hash);
    let proxy_req = Request::builder()
        .uri(format!(
            "exec-studio://{}/derived/{hash}/proxy-v1.mp4",
            harness.project.id
        ))
        .method("GET")
        .header(LEASE_HEADER, &token)
        .header(header::RANGE, "bytes=0-3145727")
        .body(Vec::new())
        .unwrap();
    let proxy_resp = harness.handle_get("console", proxy_req).await;
    assert_eq!(proxy_resp.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(proxy_resp.body().len(), MAX_AV_RESPONSE_BYTES);
}
