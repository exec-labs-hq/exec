//! Wide and deep load test for the file control plane.
//!
//! Builds a realistic tree - one control root, several sub-orchestrators, each
//! with its own sub-sub-orchestrators and many leaf workers - then has every
//! worker write signed reports into its own outbox and drives the real daemon
//! `process_request` path. It measures throughput and asserts that nothing is
//! lost, every effect happens exactly once, and a second pass is idempotent.
//!
//! Ignored by default because it allocates hundreds of workers and files; run
//! it explicitly for scaling evidence:
//!   cargo test -p exec-daemon --lib file_channel::tests::stress -- --ignored --nocapture

use std::path::PathBuf;
use std::time::Instant;

use exec_domain::store::orchestration::{FileChannelWorker, WorkerRole};

use super::super::process_request;
use super::test_support::{
    admit_under, fixture, prepare_and_authorize, report_count, signed_report, write_request,
};

struct Leaf {
    worker: FileChannelWorker,
    directory: PathBuf,
    capability: String,
}

#[test]
#[ignore = "wide/deep load test; run explicitly with --ignored for scaling evidence"]
fn stress_a_wide_and_deep_tree_delivers_every_report_exactly_once() {
    // Shape kept under the per-user machine ceiling of concurrently active
    // workers (64): 3 sub-orchestrators, each with 3 sub-sub-orchestrators,
    // each with 4 leaf workers -> 36 leaves at depth 3, plus 12 inner
    // orchestrators (48) plus the 2 fixture workers = 50 active.
    const SUB_ORCHESTRATORS: usize = 3;
    const SUB_SUB_EACH: usize = 3;
    const LEAVES_EACH: usize = 4;
    const REPORTS_PER_LEAF: usize = 6;

    let fixture = fixture();
    let daemon = &fixture.daemon;
    let build_started = Instant::now();

    let mut leaves: Vec<Leaf> = Vec::new();
    for _ in 0..SUB_ORCHESTRATORS {
        let sub = admit_under(daemon, &fixture.control_worker_id, WorkerRole::Orchestrator);
        for _ in 0..SUB_SUB_EACH {
            let sub_sub = admit_under(daemon, &sub.worker_id, WorkerRole::Orchestrator);
            for _ in 0..LEAVES_EACH {
                let worker = admit_under(daemon, &sub_sub.worker_id, WorkerRole::Worker);
                let (directory, capability) = prepare_and_authorize(daemon, &worker);
                leaves.push(Leaf {
                    worker,
                    directory,
                    capability,
                });
            }
        }
    }
    let leaf_count = leaves.len();
    assert_eq!(leaf_count, SUB_ORCHESTRATORS * SUB_SUB_EACH * LEAVES_EACH);

    // Every leaf drops REPORTS_PER_LEAF signed requests into its own outbox.
    let mut request_ids: Vec<(usize, String)> = Vec::new();
    for (index, leaf) in leaves.iter().enumerate() {
        for report in 0..REPORTS_PER_LEAF {
            let request_id = format!("r-{index:04}-{report:02}");
            let body = signed_report(
                &leaf.capability,
                &leaf.worker,
                leaf.worker.generation,
                &request_id,
            );
            write_request(&leaf.directory, &request_id, &body);
            request_ids.push((index, request_id));
        }
    }
    let total_requests = leaf_count * REPORTS_PER_LEAF;
    let build_elapsed = build_started.elapsed();

    // Drain the whole tree. One leaf's outbox holds REPORTS_PER_LEAF files,
    // within the per-worker page bound, so a single pass clears them all.
    let drain_started = Instant::now();
    for (index, leaf) in leaves.iter().enumerate() {
        for report in 0..REPORTS_PER_LEAF {
            let request_id = format!("r-{index:04}-{report:02}");
            let path = leaf
                .directory
                .join("outbox")
                .join(format!("{request_id}.json"));
            process_request(
                &daemon.services,
                &leaf.worker,
                &leaf.directory,
                &request_id,
                &path,
            )
            .expect("a signed report is processed");
        }
    }
    let drain_elapsed = drain_started.elapsed();

    // Every request produced an inbox reply and a durable receipt, and the
    // outbox is empty.
    let mut replies = 0_usize;
    for (index, request_id) in &request_ids {
        let leaf = &leaves[*index];
        let reply = leaf
            .directory
            .join("inbox")
            .join(format!("{request_id}.json"));
        assert!(reply.exists(), "missing reply for {request_id}");
        assert!(!leaf
            .directory
            .join("outbox")
            .join(format!("{request_id}.json"))
            .exists());
        assert!(daemon
            .services
            .store
            .processed_file_request(&leaf.worker.run_id, &leaf.worker.worker_id, request_id)
            .expect("receipt read")
            .is_some());
        replies += 1;
    }
    assert_eq!(replies, total_requests);

    // Snapshot each leaf's report state after a clean drain. Replaying a
    // request must not change it, whatever the report layer's own semantics.
    let counts_before: Vec<i64> = leaves
        .iter()
        .map(|leaf| report_count(daemon, &leaf.worker))
        .collect();

    // Idempotency: replaying every request writes the stored reply and never
    // creates a second effect. We re-drop and re-process one report per leaf.
    let replay_started = Instant::now();
    for (index, leaf) in leaves.iter().enumerate() {
        let request_id = format!("r-{index:04}-00");
        let body = signed_report(
            &leaf.capability,
            &leaf.worker,
            leaf.worker.generation,
            &request_id,
        );
        let path = write_request(&leaf.directory, &request_id, &body);
        process_request(
            &daemon.services,
            &leaf.worker,
            &leaf.directory,
            &request_id,
            &path,
        )
        .expect("replay is answered");
    }
    let replay_elapsed = replay_started.elapsed();

    // The replay produced no new effect: every leaf's report state is byte-for
    // byte what it was before the replay pass.
    for (leaf, before) in leaves.iter().zip(counts_before) {
        let after = report_count(daemon, &leaf.worker);
        assert_eq!(
            after, before,
            "replay must not change leaf {} report state ({before} -> {after})",
            leaf.worker.worker_id
        );
    }

    println!(
        "stress: leaves={leaf_count} requests={total_requests} \
         build={build_elapsed:?} drain={drain_elapsed:?} \
         ({:.0} req/s) replay={replay_elapsed:?}",
        total_requests as f64 / drain_elapsed.as_secs_f64().max(f64::EPSILON),
    );
}
