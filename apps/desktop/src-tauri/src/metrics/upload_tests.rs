use std::cell::RefCell;

use exec_domain::cloud_api::{send_authorized, CloudApiClient, Request as CloudRequest};
use exec_runtime_metrics::{Batch, Sample};

use super::*;

fn launch() -> Batch {
    Batch::new(vec![Sample {
        name: exec_runtime_metrics::APP_LAUNCHES_TOTAL.into(),
        labels: Default::default(),
        value: 1.0,
        buckets: vec![],
        sum: 0.0,
    }])
}

fn drained_launches() -> Option<f64> {
    exec_runtime_metrics::drain().and_then(|batch| {
        batch
            .samples
            .iter()
            .find(|sample| sample.name == exec_runtime_metrics::APP_LAUNCHES_TOTAL)
            .map(|sample| sample.value)
    })
}

/// What the registry holds for one metric. The registry and its on/off switch are process-wide, and while a test here has
/// recording on, any other test that reaches instrumented product code (video export, Motion 3D, the updater) records into
/// it too, without taking the lock. So a test may only count its own metric, never everything in the registry.
fn drained_samples(name: &str) -> Vec<Sample> {
    exec_runtime_metrics::drain()
        .map(|batch| {
            batch
                .samples
                .into_iter()
                .filter(|sample| sample.name == name)
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn the_body_carries_the_batch_and_the_install_but_no_account() {
    let body = body("0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11", "1.2.3", &launch());
    assert_eq!(body["v"], 1);
    assert_eq!(body["install_id"], "0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11");
    assert_eq!(body["app_version"], "1.2.3");
    assert_eq!(body["samples"][0]["n"], "exec_app_launches_total");
    let keys: Vec<_> = body.as_object().unwrap().keys().cloned().collect();
    assert!(
        !keys
            .iter()
            .any(|k| k.contains("user") || k.contains("email")),
        "{keys:?}"
    );
}

#[test]
fn settling_keeps_what_could_be_retried_and_drops_what_never_can_be() {
    let _turn = crate::metrics::global_test_lock();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    let batch = launch();
    let epoch = exec_runtime_metrics::consent_epoch().unwrap();

    assert_eq!(settle(Ok(()), &batch, epoch), Flush::Settled);
    assert_eq!(drained_launches(), None);

    let refused = ServiceError::new("invalid_request", "x", false);
    assert_eq!(settle(Err(refused), &batch, epoch), Flush::Settled);
    assert_eq!(drained_launches(), None);

    let busy = ServiceError::new("rate_limited", "x", true);
    assert_eq!(settle(Err(busy), &batch, epoch), Flush::Retry);
    assert_eq!(drained_launches(), Some(1.0));
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn completed_http_upload_leaves_the_registry_clean_without_dirtying_again() {
    use std::io::{Read, Write};
    use std::net::TcpListener;

    let _turn = crate::metrics::global_test_lock();
    let spool = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = [0u8; 4096];
        let _ = stream.read(&mut buf);
        stream
            .write_all(b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .unwrap();
    });

    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[]);

    let client = CloudApiClient::new(&format!("http://{addr}")).unwrap();
    let outcome = tauri::async_runtime::block_on(flush_with(
        spool.path(),
        "0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11",
        true,
        |payload| {
            let client = &client;
            async move {
                let req = CloudRequest::post(&["v1", "telemetry", "metrics"], payload)?;
                send_authorized(client, "token", req).await.map(drop)
            }
        },
    ));
    server.join().unwrap();

    assert_eq!(outcome, Flush::Settled);
    assert!(
        drained_samples(exec_runtime_metrics::APP_LAUNCHES_TOTAL).is_empty(),
        "a completed upload must leave none of its samples in the registry"
    );
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn flush_splits_over_256_series_and_reabsorbs_only_failed_chunks() {
    let _turn = crate::metrics::global_test_lock();
    let spool = tempfile::tempdir().unwrap();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();

    // Generate > 256 valid catalog series (13 harnesses * 2 operations * 15 outcomes = 390).
    let harnesses = [
        "claude_code",
        "codex",
        "pi",
        "opencode",
        "copilot",
        "cursor",
        "kimi_code",
        "grok_build",
        "omp",
        "antigravity_cli",
        "hermes",
        "muse_code",
        "other",
    ];
    let outcomes = [
        "ready",
        "reused",
        "identity_conflict",
        "duplicate_create",
        "unknown_harness",
        "not_installed",
        "needs_sign_in",
        "incompatible_version",
        "unknown_session",
        "unsupported_capability",
        "invalid_request",
        "capacity_exhausted",
        "native_protocol_error",
        "timeout",
        "internal_error",
    ];
    let mut total_recorded = 0usize;
    for harness in harnesses {
        for operation in ["create", "resume"] {
            for outcome in outcomes {
                exec_runtime_metrics::inc(
                    exec_runtime_metrics::AGENT_SESSION_OPERATIONS_TOTAL,
                    &[
                        ("harness", harness),
                        ("operation", operation),
                        ("outcome", outcome),
                    ],
                );
                total_recorded += 1;
            }
        }
    }
    assert_eq!(total_recorded, 390);

    let seen_sizes = RefCell::new(Vec::new());
    let seen_ours = RefCell::new(Vec::new());
    let call_idx = RefCell::new(0usize);
    let outcome = tauri::async_runtime::block_on(flush_with(
        spool.path(),
        "0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11",
        true,
        |payload| {
            let samples = payload["samples"].as_array().unwrap();
            seen_sizes.borrow_mut().push(samples.len());
            let ours = samples
                .iter()
                .filter(|sample| {
                    sample["n"] == exec_runtime_metrics::AGENT_SESSION_OPERATIONS_TOTAL
                })
                .count();
            seen_ours.borrow_mut().push(ours);
            let idx = {
                let mut c = call_idx.borrow_mut();
                let current = *c;
                *c += 1;
                current
            };
            async move {
                if idx == 0 {
                    Ok(())
                } else {
                    // A sample from elsewhere in the process lands while the failed chunk is being re-absorbed.
                    // Concurrent tests do this for real; recording it here makes the case deterministic.
                    exec_runtime_metrics::inc(exec_runtime_metrics::APP_UNCLEAN_EXITS_TOTAL, &[]);
                    Err(ServiceError::new("cloud_unavailable", "busy", true))
                }
            }
        },
    ));

    assert_eq!(outcome, Flush::Retry);
    let sizes = seen_sizes.into_inner();
    assert_eq!(sizes.len(), 2);
    assert!(sizes
        .iter()
        .all(|&n| n <= exec_runtime_metrics::MAX_BATCH_SAMPLES));
    let ours = seen_ours.into_inner();
    assert_eq!(ours.iter().sum::<usize>(), 390);

    let remaining = drained_samples(exec_runtime_metrics::AGENT_SESSION_OPERATIONS_TOTAL);
    assert_eq!(
        remaining.len(),
        ours[1],
        "only the failed chunk's own samples come back"
    );
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn opting_out_mid_flush_stops_sending_and_never_reabsorbs_failed_chunks() {
    let _turn = crate::metrics::global_test_lock();
    let spool = tempfile::tempdir().unwrap();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[]);

    let calls = RefCell::new(0usize);
    let outcome = tauri::async_runtime::block_on(flush_with(
        spool.path(),
        "0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11",
        true,
        |_payload| {
            *calls.borrow_mut() += 1;
            exec_runtime_metrics::set_enabled(false);
            async { Err(ServiceError::new("cloud_unavailable", "offline", true)) }
        },
    ));

    assert_eq!(*calls.borrow(), 1);
    assert_eq!(outcome, Flush::Idle);
    exec_runtime_metrics::set_enabled(true);
    assert!(
        drained_samples(exec_runtime_metrics::APP_LAUNCHES_TOTAL).is_empty(),
        "opt-out during in-flight failure must not re-populate the registry"
    );
    exec_runtime_metrics::set_enabled(false);
}

#[test]
fn failed_upload_after_opt_out_then_in_discards_the_old_batch() {
    let _turn = crate::metrics::global_test_lock();
    let spool = tempfile::tempdir().unwrap();
    exec_runtime_metrics::set_enabled(true);
    let _ = exec_runtime_metrics::drain();
    exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[]);

    let outcome = tauri::async_runtime::block_on(flush_with(
        spool.path(),
        "0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11",
        true,
        |_payload| async {
            exec_runtime_metrics::set_enabled(false);
            exec_runtime_metrics::set_enabled(true);
            exec_runtime_metrics::add(exec_runtime_metrics::APP_LAUNCHES_TOTAL, 2.0, &[]);
            Err(ServiceError::new("cloud_unavailable", "offline", true))
        },
    ));

    let remaining = drained_launches();
    exec_runtime_metrics::set_enabled(false);
    assert_eq!(remaining, Some(2.0), "only post-opt-in records may survive");
    assert_eq!(outcome, Flush::Idle);
}
