//! Repeatable full-length film benchmark with original synthetic content and local media.
use std::{fs, path::Path, sync::Arc};

use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use serde_json::{json, Value};

use super::{
    video_host_e2e_tests::fixture::{LiveHostFixture, NoopAwake},
    video_launch_proof_rig::{clips, same, Rig},
    video_project_package_tests::package_and_reopen,
};
use crate::studio::video::{
    commands::probe::probe_file,
    helper::{resolve_helper_binary, run_helper, HelperConfig, HelperMode},
    job::{cancel::CancelToken, registry::JobRegistry, run_types::SourcePathResolver},
};

// Nearest frames to the 15 editorial starts in the 61-second reference cut.
const STARTS: [u64; 16] = [
    0, 111, 234, 366, 493, 694, 914, 1024, 1116, 1209, 1313, 1506, 1572, 1665, 1761, 1830,
];
const WHITE: [u8; 3] = [255, 255, 255];
const CAPTURE_DELTA: u8 = 24;
// Native H.264 color conversion can shift a saturated channel by more than a capture pixel.
const MP4_DELTA: u8 = 40;
type FrameSamples = [[u8; 3]; 3];

/// A background unique to each shot: base-3 digits of `i + 1` on 64-step levels.
fn shot_bg(i: usize) -> [u8; 3] {
    let n = i + 1;
    [n % 3, n / 3 % 3, n / 9 % 3].map(|d| 24 + 64 * d as u8)
}

fn pixel_near(p: [u8; 3], want: [u8; 3], delta: u8) -> bool {
    p.into_iter().zip(want).all(|(a, b)| a.abs_diff(b) <= delta)
}

fn distance(p: [u8; 3], q: [u8; 3]) -> u32 {
    p.into_iter()
        .zip(q)
        .map(|(a, b)| u32::from(a.abs_diff(b)).pow(2))
        .sum()
}

/// Samples are [top-left, bottom-right, bottom-middle]: the card is centred at its shot start
/// (bottom-middle white) and at the right at its end (bottom-right white); the other stays background.
fn check_px(what: &str, p: FrameSamples, shot: usize, card_at_end: bool, delta: u8) {
    let (white, bare) = if card_at_end {
        (p[1], p[2])
    } else {
        (p[2], p[1])
    };
    let bg = shot_bg(shot);
    assert!(
        pixel_near(p[0], bg, delta),
        "{what}: shot {shot} background {p:?}"
    );
    let expected_distance = distance(p[0], bg);
    assert!(
        (0..STARTS.len() - 1).all(|i| i == shot || distance(p[0], shot_bg(i)) > expected_distance),
        "{what}: background {p:?} is closer to a different shot than {shot}"
    );
    assert!(
        pixel_near(white, WHITE, CAPTURE_DELTA) && pixel_near(bare, bg, delta),
        "{what}: card position {p:?}"
    );
}

/// Mid-frame time in whole milliseconds, the native frame-decode convention.
fn mid_ms(f: u64) -> u64 {
    ((2 * f + 1) * 1000 + 30) / 60
}

/// Dark shot with a white card sliding linearly from the bottom centre to the bottom right.
fn card_scene(bg: [u8; 3], secs: f64) -> String {
    format!(
        r##"<template><style>#root{{position:absolute;inset:0;background:rgb({},{},{})}}#c{{position:absolute;top:80%;left:37.5%;width:25%;height:20%;background:#fff}}</style>
<div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><div id="c"></div></div>
<script>document.querySelector('#c').dataset.beat = ExecKit.param('beat', 'x');
const tl = gsap.timeline({{ paused: true }}); tl.fromTo('#c', {{ left: '37.5%' }}, {{ left: '75%', duration: {secs}, ease: 'none' }}, 0); window.__timelines["$ID"] = tl;</script></template>"##,
        bg[0], bg[1], bg[2]
    )
}

/// 16-bit mono sine, long enough to cover the whole film.
fn write_tone(path: &Path, secs: u32) {
    let (rate, n) = (8000u32, 8000 * secs);
    let mut out = [
        b"RIFF".as_slice(),
        &(36 + n * 2).to_le_bytes(),
        b"WAVEfmt ",
        &16u32.to_le_bytes(),
    ]
    .concat();
    out.extend([1, 0, 1, 0]);
    out.extend(rate.to_le_bytes());
    out.extend((rate * 2).to_le_bytes());
    out.extend([2, 0, 16, 0]);
    out.extend_from_slice(b"data");
    out.extend((n * 2).to_le_bytes());
    for i in 0..n {
        let v = ((i as f64 * 440.0 * std::f64::consts::TAU / rate as f64).sin() * 8000.0) as i16;
        out.extend(v.to_le_bytes());
    }
    fs::write(path, out).unwrap();
}

/// Native `peaks-v1` bins of the exported MP4: one byte per 20 ms, peak magnitude >> 7.
async fn mp4_peaks(rig: &Rig<'_>, mp4: &Path) -> Vec<u8> {
    let dir = mp4.parent().unwrap().join("peaks");
    fs::create_dir_all(&dir).unwrap();
    let out = dir.join("peaks-v1.bin");
    run_helper(
        &rig.cfg, "peaks-proof", HelperMode::Derive,
        json!({"v": 1, "roots": [mp4.parent().unwrap().to_string_lossy()], "outDir": dir.to_string_lossy(),
               "recipe": "peaks-v1", "path": mp4.to_string_lossy(), "out": out.to_string_lossy()}),
        CancelToken::new(), |_| {},
    ).await.expect("peaks derive");
    fs::read(out).unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn glean_paced_61s_fifteen_shot_film_persists_renders_and_exports_with_music() {
    crate::studio::test_project::skip_without_gpu!();
    let fx = LiveHostFixture::spawn().await;
    let p = fx.open_ready_project("run_proof").await;
    let pid = &p.project_id;
    let wav = p.project_dir.join("tone.wav");
    write_tone(&wav, 62);
    let bytes = fs::read(&wav).unwrap();
    let hash: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, &bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let stored = p.project_dir.join("media").join(&hash[..2]);
    fs::create_dir_all(&stored).unwrap();
    fs::rename(&wav, stored.join(format!("{hash}.wav"))).unwrap();
    fx.host_call(
        "media.register",
        json!({
            "projectId": pid, "hash": hash, "ext": "wav", "kind": "audio", "mime": "audio/wav",
            "bytes": bytes.len(), "source": "imported", "durationMs": 62000, "hasAudio": true,
        }),
    )
    .await
    .unwrap();
    let edit = |ops: Value| {
        fx.mcp_host_roundtrip(
            "video_timeline_edit",
            json!({"canvas": pid, "ops": ops}),
            pid,
            &p.authority,
        )
    };
    let set = edit(json!([
        {"op":"settings","width":640,"height":360,"fps":30,"require_empty":true},
        {"op":"track_add","id":"film","kind":"motion","name":"Shots"},
        {"op":"track_add","id":"music","kind":"music","name":"Music"},
        {"op":"place","track":"music","start":0,"clip":{"id":"bed","type":"media","mediaKind":"audio","name":"Bed","dur":1830,
            "src":{"hash":hash,"ext":"wav"}}},
    ])).await;
    assert_eq!(set.value["applied"], 4);
    for (i, w) in STARTS.windows(2).enumerate() {
        let dur = w[1] - w[0];
        fx.mcp_host_roundtrip("video_motion_write", json!({
            "canvas": pid, "name": format!("Shot {i}"), "html": card_scene(shot_bg(i), dur as f64 / 30.0),
            "params": {"beat": format!("beat-{i}")},
            "params_def": [{"key":"beat","type":"text","label":"Beat","default":"x"}],
            "place": {"track":"film","start":w[0],"dur":dur},
        }), pid, &p.authority).await;
    }
    let beats = |all: &Value| -> Vec<Value> {
        let mut v: Vec<Value> = all
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["track"] == "film")
            .cloned()
            .collect();
        v.sort_by_key(|c| c["start"].as_u64());
        v
    };
    let check = |all: &Value| {
        let shots = beats(all);
        assert_eq!(shots.len(), 15);
        for (i, c) in shots.iter().enumerate() {
            assert_eq!(
                (c["start"].as_u64(), c["dur"].as_u64()),
                (Some(STARTS[i]), Some(STARTS[i + 1] - STARTS[i]))
            );
            assert_eq!(c["params"]["beat"], format!("beat-{i}"));
            assert_eq!(c["paramDefs"][0]["key"], "beat");
        }
        assert!(all
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == "bed" && c["dur"] == 1830));
    };
    let authored = clips(&fx, pid).await;
    check(&authored);

    let (reopened, saved, inspected) = package_and_reopen(&fx, &p).await;
    assert_eq!(saved["durationFrames"], 1830);
    assert_eq!(
        inspected["plan"]["placements"].as_array().unwrap().len(),
        15
    );
    check(&clips(&fx, &reopened).await);

    let rig = Rig {
        fx: &fx,
        cfg: HelperConfig::new(resolve_helper_binary().unwrap(), p.app_data.clone()),
        jobs: JobRegistry::new(Arc::new(NoopAwake)),
        project_id: reopened,
        seq: 0.into(),
    };
    // Both sides of every join: the first and last frame of each of the 15 shots.
    let frames: Vec<u64> = STARTS.windows(2).flat_map(|w| [w[0], w[1] - 1]).collect();
    let s = rig.reviewed_frames(&frames).await;
    assert_eq!(s.len(), frames.len());
    let at = |f: u64| s[frames.iter().position(|x| *x == f).unwrap()];
    for i in 0..15 {
        check_px(
            &format!("frame {}", STARTS[i]),
            s[2 * i],
            i,
            false,
            CAPTURE_DELTA,
        );
        check_px(
            &format!("frame {}", STARTS[i + 1] - 1),
            s[2 * i + 1],
            i,
            true,
            CAPTURE_DELTA,
        );
    }
    // Reverse seek reaches the same handoff state: the shot end, its start, then its end again.
    let back = rig.reviewed_frames(&[1115, 1024, 1115, 1116]).await;
    assert!(
        same(back[0], at(1115))
            && same(back[2], at(1115))
            && same(back[1], at(1024))
            && same(back[3], at(1116))
    );

    let resolver: SourcePathResolver = {
        let media = fx.root.join("reopen/project/media");
        Arc::new(move |h, e| Ok(media.join(&h[..2]).join(format!("{h}.{e}"))))
    };
    let mp4 = rig.export_with_sources(&p.downloads, resolver).await;
    let parent = mp4.parent().unwrap().canonicalize().unwrap();
    let facts = probe_file(
        &p.app_data,
        &parent,
        &parent.join(mp4.file_name().unwrap()),
        fs::metadata(&mp4).unwrap().len(),
        CancelToken::new(),
    )
    .await
    .unwrap();
    assert!(facts.has_audio, "exported MP4 carries the music lane");
    assert!((facts.fps.unwrap() - 30.0).abs() < 0.01);
    // Well under one 33.3 ms frame.
    assert!(
        facts.duration_ms.abs_diff(61_000) <= 16,
        "duration {}ms",
        facts.duration_ms
    );
    // Joins before shots 1, 5, 8 and 13 (two or more in the middle), plus the final hold.
    for i in [1usize, 5, 8, 13] {
        let (a, b) = (STARTS[i] - 1, STARTS[i]);
        let (before, after) = (
            rig.export_frame(&mp4, mid_ms(a), &format!("cut-{i}-before"))
                .await,
            rig.export_frame(&mp4, mid_ms(b), &format!("cut-{i}-after"))
                .await,
        );
        check_px(&format!("mp4 frame {a}"), before, i - 1, true, MP4_DELTA);
        check_px(&format!("mp4 frame {b}"), after, i, false, MP4_DELTA);
    }
    let hold = rig.export_frame(&mp4, mid_ms(1829), "final-hold").await;
    check_px("mp4 final hold", hold, 14, true, MP4_DELTA);

    // The music is audible in the first and last second of the MP4 (20 ms bins, tone peaks at 62).
    let peaks = mp4_peaks(&rig, &mp4).await;
    assert!(peaks.len().abs_diff(3050) <= 3, "{} bins", peaks.len());
    for (name, win) in [
        ("first", &peaks[..50]),
        ("last", &peaks[peaks.len() - 50..]),
    ] {
        assert!(
            win.iter().copied().max() >= Some(20),
            "{name} second silent: {win:?}"
        );
    }
}
