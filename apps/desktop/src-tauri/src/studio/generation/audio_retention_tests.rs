#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Paid audio retention across tab close, agent turn end, and closed-draft library fallback (F10.2).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use serde_json::Map;

use super::audio_test_support::{future_deadline, stream_server, DiskAudioHarness, StreamReply};
use super::fences::{BoxFuture, Fences};
use super::runner_audio::{drive_audio, AudioPlan, AudioSettlement};
use crate::studio::{deadline::Deadline, host::errors};

fn music_plan() -> AudioPlan {
    AudioPlan {
        kind: "music".into(),
        prompt: Some("Cinematic strings".into()),
        text: None,
        model: "openrouter:google/lyria-3-pro-preview".into(),
        params: Map::new(),
        requested_length_s: None,
        refs: Vec::new(),
    }
}

fn client_or_turn_fences(closed: &Arc<AtomicBool>, project_gone: &Arc<AtomicBool>) -> Fences {
    let retained = Arc::new(AtomicBool::new(false));
    let authorize = {
        let (closed, project_gone, retained) =
            (closed.clone(), project_gone.clone(), retained.clone());
        Arc::new(
            move |_: Deadline| -> BoxFuture<'static, Result<(), exec_domain::reliability::ServiceError>> {
                let gone = project_gone.load(Ordering::Acquire);
                let client_lost =
                    closed.load(Ordering::Acquire) && !retained.load(Ordering::Acquire);
                Box::pin(async move {
                    if gone || client_lost {
                        Err(errors::unavailable())
                    } else {
                        Ok(())
                    }
                })
            },
        )
    };
    let local = {
        let (closed, project_gone, retained) =
            (closed.clone(), project_gone.clone(), retained.clone());
        Arc::new(move |_: Deadline| {
            if project_gone.load(Ordering::Acquire)
                || (closed.load(Ordering::Acquire) && !retained.load(Ordering::Acquire))
            {
                Err(errors::unavailable())
            } else {
                Ok(())
            }
        })
    };
    Fences {
        authorize,
        local,
        recheck: None,
        retained,
    }
}

#[tokio::test]
async fn tab_closing_or_turn_ending_mid_stream_retains_paid_audio_writes_library_and_completes() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/mpeg",
        extra_headers: vec![("X-Exec-Generation-Id", "gw_retained_1")],
        chunks: vec![vec![0x49, 0x44, 0x33, 0x04], vec![0xFF, 0xFB, 0x90, 0x64]],
        chunked: true,
        declared_len: None,
    });
    let closed = Arc::new(AtomicBool::new(false));
    let project_gone = Arc::new(AtomicBool::new(false));
    let fences = client_or_turn_fences(&closed, &project_gone);
    let mut harness = DiskAudioHarness::new(client, 18_000);
    harness.close_client_mid_stream = Some(closed.clone());
    let mut settlement = AudioSettlement::default();

    drive_audio(
        &fences,
        &harness,
        "gen_audio_retained",
        future_deadline(),
        &music_plan(),
        &mut settlement,
    )
    .await
    .expect("paid audio stream must survive tab close / turn end");
    server.join().unwrap();

    assert!(closed.load(Ordering::Acquire));
    assert!(fences.is_retained());
    assert!(harness.saved_to_library.load(Ordering::Acquire));
    assert!(harness.completed.lock().unwrap().is_some());
    assert_eq!(harness.media_files_recursive().len(), 1);
}

#[tokio::test]
async fn paid_audio_still_saves_to_user_library_even_when_originating_draft_was_removed() {
    let (client, server) = stream_server(StreamReply {
        status: 200,
        content_type: "audio/mpeg",
        extra_headers: vec![("X-Exec-Generation-Id", "gw_draft_gone")],
        chunks: vec![vec![0x49, 0x44, 0x33, 0x04], vec![0xFF, 0xFB, 0x90, 0x64]],
        chunked: true,
        declared_len: None,
    });
    let closed = Arc::new(AtomicBool::new(false));
    let project_gone = Arc::new(AtomicBool::new(false));
    let fences = client_or_turn_fences(&closed, &project_gone);
    let mut harness = DiskAudioHarness::new(client, 18_000);
    harness.close_client_mid_stream = Some(project_gone.clone());
    let mut settlement = AudioSettlement::default();

    let err = drive_audio(
        &fences,
        &harness,
        "gen_audio_draft_gone",
        future_deadline(),
        &music_plan(),
        &mut settlement,
    )
    .await
    .expect_err("project installation stops cleanly when project is gone");
    server.join().unwrap();

    assert_eq!(err.code, "unavailable");
    assert!(
        harness.saved_to_library.load(Ordering::Acquire),
        "completed paid audio must still be saved into user's generated_audio library"
    );
    assert!(harness.completed.lock().unwrap().is_none());
}
