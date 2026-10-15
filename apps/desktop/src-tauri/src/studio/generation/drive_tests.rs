//! `drive` executed over fake `Effects` and fake `Fences` (contracts 13.6): the existing runner
//! moved behind the seam, proven without an AppHandle, a Host or a provider. These are
//! characterization tests of the extracted runner, not RED claims.
use std::sync::atomic::Ordering;

use super::drive_support::*;

#[tokio::test]
async fn a_successful_run_follows_the_exact_effect_order_with_count_plus_one_progress_writes() {
    let log: Log = Default::default();
    let effects = fake(&log, Some("0.27"), None);
    let (result, cost) = run(&effects, &fences(&log, None), &plan(2, 1)).await;
    result.unwrap();
    assert_eq!(cost.as_deref(), Some("0.27"));
    assert_eq!(
        without_fences(&log),
        [
            "progress:0",
            "read_refs",
            "post:gen_test",
            "decode",
            "install",
            "host:media.register",
            "remember",
            "progress:1",
            "install",
            "host:media.register",
            "remember",
            "progress:2",
            "host:generation.complete"
        ]
    );
    let complete = effects.complete.lock().unwrap().clone().unwrap();
    assert_eq!(complete["costUsd"], "0.27");
    assert_eq!(complete["outputs"].as_array().unwrap().len(), 2);
    assert_eq!(effects.posts.load(Ordering::Acquire), 1);
}

#[tokio::test]
async fn a_full_fence_precedes_every_reference_post_decode_and_install_effect() {
    let log: Log = Default::default();
    let effects = fake(&log, None, None);
    let (result, _) = run(&effects, &fences(&log, None), &plan(2, 1)).await;
    result.unwrap();
    let entries = log.lock().unwrap().clone();
    for (index, entry) in entries.iter().enumerate() {
        if entry == "read_refs"
            || entry.starts_with("post:")
            || entry == "decode"
            || entry == "install"
        {
            assert_eq!(
                entries[index - 1],
                "fence",
                "{entry} ran without a full fence right before it"
            );
        }
    }
}

#[tokio::test]
async fn four_images_make_exactly_five_progress_writes_and_four_outputs() {
    let log: Log = Default::default();
    let effects = fake(&log, None, None);
    let (result, _) = run(&effects, &fences(&log, None), &plan(4, 0)).await;
    result.unwrap();
    let progress = log
        .lock()
        .unwrap()
        .iter()
        .filter(|entry| entry.starts_with("progress:"))
        .count();
    assert_eq!(progress, 5);
    assert_eq!(
        effects.complete.lock().unwrap().clone().unwrap()["outputs"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    assert!(effects
        .complete
        .lock()
        .unwrap()
        .clone()
        .unwrap()
        .get("costUsd")
        .is_none());
}
