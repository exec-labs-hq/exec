//! A motion cut survives packaging, reopens independently, and stitches at the same frame in the MP4.
use std::{fs, sync::Arc};

use serde_json::{json, Value};

use super::{
    video_host_e2e_tests::fixture::{LiveHostFixture, NoopAwake, ReadyProject},
    video_launch_proof_rig::{clips, near, rgb, same, scene_html, Rig},
};
use crate::studio::{
    duplicate_stage::DuplicateStage,
    video::{
        helper::{resolve_helper_binary, HelperConfig},
        job::registry::JobRegistry,
    },
};

/// Packages the authored project, reopens the package as an independent project and returns its id.
pub(super) async fn package_and_reopen(
    fx: &LiveHostFixture,
    p: &ReadyProject,
) -> (String, Value, Value) {
    let pid = &p.project_id;
    let output = DuplicateStage::create_for_package(p.downloads.clone()).unwrap();
    let saved = fx
        .host_call(
            "project.packageVideo",
            json!({
                "projectId": pid, "clientId":"e2e-client", "callerActor":"agent:run_proof",
                "stageDirectory":output.directory(), "stageLease":{"token":output.token},
            }),
        )
        .await
        .unwrap();
    let exported = output.publish_package("launch.exec-motion").unwrap();
    assert!(exported.join("motion-project.json").is_file());
    let inspected = fx
        .host_call(
            "editor.inspectMotionImport",
            json!({"sourceDirectory":exported}),
        )
        .await
        .unwrap();
    assert_eq!(inspected["kind"], "plan");
    assert_eq!(inspected["plan"]["snapshotHash"], saved["snapshotHash"]);

    let stage = fx.root.join("reopen");
    fs::create_dir(&stage).unwrap();
    let prepared = fx.host_call("editor.prepareMotionImport", json!({
        "sourceDirectory":exported, "stageDirectory":stage, "expectedSnapshotHash":saved["snapshotHash"],
    })).await.unwrap();
    assert_eq!(prepared["kind"], "project", "{prepared}");
    let reopened = prepared["projectId"].as_str().unwrap();
    assert_ne!(reopened, pid.as_str());
    fx.host_call("project.open", json!({
        "projectDir": stage.join("project"), "wiringDir": fx.root.join("reopen-wiring"),
        "blobDir": fx.root.join("reopen-blobs"), "clientId":"reopened-client", "actor":"person:e2e",
    })).await.unwrap();
    fx.host_call(
        "run.end",
        json!({"projectId":pid,"runId":"run_proof","outcome":"completed"}),
    )
    .await
    .unwrap();
    (reopened.to_owned(), saved, inspected)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn original_motion_folder_reopens_and_renders_the_same_scene_boundary() {
    let fx = LiveHostFixture::spawn().await;
    let p = fx.open_ready_project("run_proof").await;
    let pid = &p.project_id;
    let settings = fx
        .mcp_host_roundtrip(
            "video_timeline_edit",
            json!({
                "canvas": pid, "ops": [
                    {"op":"settings","width":640,"height":360,"fps":30,"require_empty":true},
                    {"op":"track_add","id":"motion","kind":"motion","name":"Scenes"}
                ],
            }),
            pid,
            &p.authority,
        )
        .await;
    assert_eq!(settings.value["applied"], 2);
    for (index, (color, label)) in [("#144054", "Set up"), ("#a6384e", "Payoff")]
        .into_iter()
        .enumerate()
    {
        fx.mcp_host_roundtrip(
            "video_motion_write",
            json!({
                "canvas":pid, "name":label, "html":scene_html(color, label),
                "place":{"track":"motion","start":index * 30,"dur":30},
            }),
            pid,
            &p.authority,
        )
        .await;
    }
    let original_clips = clips(&fx, pid).await;
    assert_eq!(original_clips.as_array().unwrap().len(), 2);

    let (reopened, saved, inspected) = package_and_reopen(&fx, &p).await;
    assert_eq!(saved["durationFrames"], 60);
    assert_eq!(inspected["plan"]["placements"].as_array().unwrap().len(), 2);
    assert_eq!(clips(&fx, &reopened).await, original_clips);

    let rig = Rig {
        fx: &fx,
        cfg: HelperConfig::new(resolve_helper_binary().unwrap(), p.app_data),
        jobs: JobRegistry::new(Arc::new(NoopAwake)),
        project_id: reopened,
        seq: 0.into(),
    };
    let previews = rig.reviewed_frames(&[29, 30]).await;
    assert!(near(previews[0], rgb("#144054")), "{:?}", previews[0]);
    assert!(near(previews[1], rgb("#a6384e")), "{:?}", previews[1]);

    let mp4 = rig.export_from_plan(&p.downloads).await;
    let before = rig.export_frame(&mp4, 970, "before-cut").await;
    let after = rig.export_frame(&mp4, 1010, "after-cut").await;
    assert!(same(before, previews[0]), "{before:?}");
    assert!(same(after, previews[1]), "{after:?}");
}
