//! Launch-film review loop on the real host and the real `exec-media`: a 25 s Exec product demo is planned as
//! a storyboard, approved by a person, revised in one scene through the Ask agent route, reopened, and exported
//! from the host-generated export plan. The reviewed frame is compared with the decoded export, and the
//! neighbouring shots must keep their source and timing.
//!
//! This is the fixture path: no signed-in app and no live agent. The agent calls go through the same strict
//! argument checks, routing and host envelope as `video_*` tools.
use std::sync::Arc;

use serde_json::{json, Value};

use super::identity::Authority;
use super::video_host_e2e_tests::fixture::{LiveHostFixture, NoopAwake};
use super::video_launch_proof_rig::{
    agent, board, clips, near, rgb, same, scene_html, Rig, REVISED_BG, SCENES, SCENE_F,
};
use super::video_launch_proof_still::still_path;
use crate::studio::video::{
    helper::{resolve_helper_binary, HelperConfig},
    job::registry::JobRegistry,
};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approved_launch_board_revised_in_one_scene_reopens_and_exports_with_neighbours_intact() {
    crate::studio::test_project::skip_without_gpu!();
    let fx = LiveHostFixture::spawn().await;
    let exe = resolve_helper_binary().expect("staged exec-media binary must exist");
    let p = fx.open_ready_project("run_proof").await;
    let pid = p.project_id.clone();
    let rig = Rig {
        fx: &fx,
        cfg: HelperConfig::new(exe, p.app_data.clone()),
        jobs: JobRegistry::new(Arc::new(NoopAwake)),
        project_id: pid.clone(),
        seq: 0.into(),
    };
    let call = |tool: &'static str, args: Value, who: Authority| {
        let (fx, pid) = (&fx, pid.clone());
        async move { fx.mcp_host_roundtrip(tool, args, &pid, &who).await.value }
    };

    // The agent plans five scenes, 5 s each, and gives each a linked draft clip.
    let mut ops = vec![
        json!({"op": "settings", "width": 640, "height": 360, "fps": 30, "require_empty": true}),
        json!({"op": "track_add", "id": "t_scenes", "kind": "motion", "name": "Scenes"}),
    ];
    call(
        "video_timeline_edit",
        json!({"canvas": pid, "ops": ops.split_off(0)}),
        p.authority.clone(),
    )
    .await;
    let mut ids = Vec::new();
    for (i, (_, bg, headline)) in SCENES.iter().enumerate() {
        let w = call(
            "video_motion_write",
            json!({
                "canvas": pid, "html": scene_html(bg, headline), "name": headline,
                "place": {"track": "t_scenes", "start": i as u64 * SCENE_F, "dur": SCENE_F},
            }),
            p.authority.clone(),
        )
        .await;
        ids.push(w["clip"]["id"].as_str().unwrap().to_owned());
    }
    let adds: Vec<Value> = SCENES.iter().enumerate().map(|(i, (id, _, h))| json!({
        "op": "storyboard", "edit": {"kind": "add", "id": id, "beat": h, "copy": h, "plannedDurF": SCENE_F, "clipIds": [ids[i]]},
    })).collect();
    call(
        "video_timeline_edit",
        json!({"canvas": pid, "ops": adds}),
        p.authority.clone(),
    )
    .await;
    let read = call(
        "video_timeline_read",
        json!({"canvas": pid, "include": ["storyboard"]}),
        p.authority.clone(),
    )
    .await;
    let planned = board(&read);
    assert_eq!(planned.len(), 5);
    assert!(planned
        .iter()
        .all(|s| s["status"]["approval"] == "none" && s["status"]["actual"]["durF"] == SCENE_F));

    // An agent cannot approve.
    let err = fx
        .mcp_host_roundtrip_result(
            "video_timeline_edit",
            json!({"canvas": pid, "ops": [{"op": "storyboard",
        "edit": {"kind": "approve", "id": "s1", "reviewed": planned[0]["status"]["revision"]}}]}),
            &pid,
            &p.authority,
        )
        .await;
    err.map(|o| o.value.to_string())
        .expect_err("agent approval must be refused");
    let still = call(
        "video_timeline_read",
        json!({"canvas": pid, "include": ["storyboard"]}),
        p.authority.clone(),
    )
    .await;
    assert!(
        board(&still)
            .iter()
            .all(|s| s["status"]["approval"] == "none"),
        "a refused approval must change nothing"
    );
    fx.host_call(
        "run.end",
        json!({"projectId": pid, "runId": "run_proof", "outcome": "completed"}),
    )
    .await
    .unwrap();

    // The person reviews a frame from each scene, then approves exactly the revisions they saw.
    let mids: Vec<u64> = (0..5).map(|i| i * SCENE_F + SCENE_F / 2).collect();
    let reviewed_before = rig.reviewed_frames(&mids).await;
    for (i, s) in SCENES.iter().enumerate() {
        assert!(near(reviewed_before[i], rgb(s.1)), "reviewed frame {i}");
    }
    let person = |edits: Vec<Value>| {
        let ops: Vec<Value> = edits
            .into_iter()
            .map(|e| json!({"op": "storyboard", "edit": e}))
            .collect();
        fx.host_call(
            "timeline.edit",
            json!({"projectId": pid, "clientId": "e2e-client", "actor": "person:e2e", "ops": ops}),
        )
    };
    let approvals = planned
        .iter()
        .map(|s| json!({"kind": "approve", "id": s["id"], "reviewed": s["status"]["revision"]}))
        .collect();
    assert_eq!(person(approvals).await.unwrap()["applied"], 5);
    let middle_rev = planned[2]["status"]["revision"].clone();
    person(vec![json!({"kind": "comment", "id": "s3", "by": "agent", "text": "Warmer colour, keep the headline", "reviewed": middle_rev})]).await.unwrap();
    let before = clips(&fx, &pid).await;

    // Ask agent: a new run revises only the middle scene with the version it read.
    fx.host_call(
        "run.begin",
        json!({"projectId": pid, "runId": "run_rev", "actor": "agent:run_rev"}),
    )
    .await
    .unwrap();
    let rev = agent(&p.authority, "run_rev");
    let src = call(
        "video_timeline_read",
        json!({"canvas": pid, "clip": ids[2], "source": true}),
        rev.clone(),
    )
    .await;
    let version = src["motion"]["version"].as_str().unwrap().to_owned();
    let written = call("video_motion_write", json!({
        "canvas": pid, "clip": ids[2], "html": scene_html(REVISED_BG, SCENES[2].2), "expected_version": version,
    }), rev.clone()).await;
    assert!(written.get("conflict").is_none(), "{written}");
    let read = call(
        "video_timeline_read",
        json!({"canvas": pid, "include": ["storyboard"]}),
        rev,
    )
    .await;
    let revised = board(&read);
    let states: Vec<&str> = revised
        .iter()
        .map(|s| s["status"]["approval"].as_str().unwrap())
        .collect();
    assert_eq!(
        states,
        ["approved", "approved", "stale", "approved", "approved"]
    );
    assert_eq!(revised[2]["status"]["feedback"][0]["by"], "person");
    assert_eq!(revised[2]["status"]["feedback"][0]["outdated"], true);
    fx.host_call(
        "run.end",
        json!({"projectId": pid, "runId": "run_rev", "outcome": "completed"}),
    )
    .await
    .unwrap();

    // Neighbours keep source and timing; only the middle clip's source changed.
    let after = clips(&fx, &pid).await;
    for i in [0usize, 1, 3, 4] {
        assert_eq!(before[i], after[i], "neighbour {i}");
    }
    assert_ne!(before[2]["source"], after[2]["source"]);
    assert_eq!(
        (before[2]["start"].clone(), before[2]["dur"].clone()),
        (after[2]["start"].clone(), after[2]["dur"].clone())
    );

    // The person reviews the revised frame, and approves that revision.
    let reviewed_after = rig.reviewed_frames(&mids).await;
    assert!(near(reviewed_after[2], rgb(REVISED_BG)));
    for i in [0usize, 1, 3, 4] {
        assert!(
            same(reviewed_after[i], reviewed_before[i]),
            "reviewed neighbour {i}"
        );
    }
    person(vec![
        json!({"kind": "approve", "id": "s3", "reviewed": revised[2]["status"]["revision"]}),
    ])
    .await
    .unwrap();

    // Production still: stale and out-of-scene requests publish nothing, the current one is stored and linked.
    let (still, stored) = rig
        .still_round_trip(
            &p.project_dir,
            planned[2]["status"]["revision"].as_str().unwrap(),
            revised[2]["status"]["revision"].as_str().unwrap(),
            mids[2],
        )
        .await;

    // Reopen: notes, approvals, order and clips persist.
    fx.host_call(
        "project.close",
        json!({"projectId": pid, "clientId": "e2e-client"}),
    )
    .await
    .unwrap();
    fx.host_call("project.unload", json!({"projectId": pid}))
        .await
        .unwrap();
    fx.host_call("project.open", json!({"projectDir": p.project_dir, "wiringDir": fx.root.join("wiring"), "blobDir": fx.root.join("blobs"),
        "clientId": "e2e-client-2", "actor": "person:e2e"})).await.unwrap();
    fx.host_call(
        "run.begin",
        json!({"projectId": pid, "runId": "run_read", "actor": "agent:run_read"}),
    )
    .await
    .unwrap();
    let read = call(
        "video_timeline_read",
        json!({"canvas": pid, "include": ["storyboard"]}),
        agent(&p.authority, "run_read"),
    )
    .await;
    let reopened = board(&read);
    let ids_now: Vec<&str> = reopened.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert_eq!(ids_now, ["s1", "s2", "s3", "s4", "s5"]);
    assert!(reopened
        .iter()
        .all(|s| s["status"]["approval"] == "approved"));
    assert_eq!(
        reopened[2]["status"]["feedback"][0]["text"],
        "Warmer colour, keep the headline"
    );
    assert_eq!(clips(&fx, &pid).await, after);
    // The still survives reopen, is current, and its file is still there to display.
    assert_eq!(reopened[2]["status"]["keyframe"]["hash"], still["hash"]);
    assert_eq!(reopened[2]["status"]["keyframe"]["current"], true);
    assert!(still_path(&p.project_dir, &still).is_file());
    fx.host_call(
        "run.end",
        json!({"projectId": pid, "runId": "run_read", "outcome": "completed"}),
    )
    .await
    .unwrap();

    // Export from the host-generated plan, then decode the MP4.
    let mp4 = rig.export_from_plan(&p.downloads).await;
    for (i, s) in SCENES.iter().enumerate() {
        let got = rig
            .export_frame(&mp4, i as u64 * 5000 + 2500, &format!("e{i}"))
            .await;
        let want = if i == 2 { rgb(REVISED_BG) } else { rgb(s.1) };
        assert!(near(got, want), "export scene {i}: {got:?}");
        // The exported frame is the frame the person reviewed, and for the revised beat the stored still.
        if i == 2 {
            assert!(
                same(got, stored),
                "export vs stored still: {got:?} vs {stored:?}"
            );
        }
        let reviewed = if i == 2 {
            reviewed_after[i]
        } else {
            reviewed_before[i]
        };
        assert!(
            same(got, reviewed),
            "export vs reviewed scene {i}: {got:?} vs {reviewed:?}"
        );
    }
    assert!(
        !near(rig.export_frame(&mp4, 7500, "old").await, rgb(SCENES[2].1)),
        "old middle scene must be gone"
    );
}
