use std::sync::atomic::Ordering;
use std::sync::Mutex;

use super::*;

/// The global registry is shared by every test thread; tests that touch it take turns.
static GLOBAL: Mutex<()> = Mutex::new(());

fn counter_value(samples: &[Sample], name: &str, labels: &[(&str, &str)]) -> Option<f64> {
    samples
        .iter()
        .find(|s| {
            s.name == name
                && s.labels.len() == labels.len()
                && labels
                    .iter()
                    .all(|(k, v)| s.labels.get(*k).map(String::as_str) == Some(*v))
        })
        .map(|s| s.value)
}

#[test]
fn counters_accumulate_per_label_set_and_drain_empties_the_registry() {
    let registry = Registry::default();
    registry
        .add(APP_CLOUD_REQUESTS_TOTAL, 2.0, &[("outcome", "ok")])
        .unwrap();
    registry
        .add(APP_CLOUD_REQUESTS_TOTAL, 1.0, &[("outcome", "ok")])
        .unwrap();
    registry
        .add(APP_CLOUD_REQUESTS_TOTAL, 1.0, &[("outcome", "unreachable")])
        .unwrap();
    let samples = registry.drain();
    assert_eq!(
        counter_value(&samples, APP_CLOUD_REQUESTS_TOTAL, &[("outcome", "ok")]),
        Some(3.0)
    );
    assert_eq!(
        counter_value(
            &samples,
            APP_CLOUD_REQUESTS_TOTAL,
            &[("outcome", "unreachable")]
        ),
        Some(1.0)
    );
    assert!(
        registry.is_empty(),
        "a drained registry must start the next interval from zero"
    );
}

#[test]
fn records_that_break_the_catalog_are_refused_and_leave_nothing_behind() {
    let registry = Registry::default();
    let cases = [
        (
            registry.add("exec_app_not_real_total", 1.0, &[]),
            Refusal::UnknownMetric,
        ),
        (
            registry.add(APP_CLOUD_REQUESTS_TOTAL, 1.0, &[("outcome", "weird")]),
            Refusal::InvalidLabels,
        ),
        (
            registry.add(APP_CLOUD_REQUESTS_TOTAL, 1.0, &[]),
            Refusal::InvalidLabels,
        ),
        (
            registry.add(
                APP_CLOUD_REQUESTS_TOTAL,
                1.0,
                &[("outcome", "ok"), ("user", "alice")],
            ),
            Refusal::InvalidLabels,
        ),
        (
            registry.add(APP_LAUNCHES_TOTAL, -1.0, &[]),
            Refusal::InvalidValue,
        ),
        (
            registry.add(APP_LAUNCHES_TOTAL, f64::NAN, &[]),
            Refusal::InvalidValue,
        ),
        (
            registry.observe(APP_LAUNCHES_TOTAL, 1.0, &[]),
            Refusal::InvalidValue,
        ),
        (
            registry.add(
                APP_CLOUD_REQUEST_DURATION_SECONDS,
                1.0,
                &[("outcome", "ok")],
            ),
            Refusal::InvalidValue,
        ),
        (
            registry.observe(
                APP_CLOUD_REQUEST_DURATION_SECONDS,
                -0.5,
                &[("outcome", "ok")],
            ),
            Refusal::InvalidValue,
        ),
    ];
    for (result, want) in cases {
        assert_eq!(result, Err(want));
    }
    assert!(registry.is_empty());
}

#[test]
fn a_counter_saturates_below_what_the_api_accepts() {
    let registry = Registry::default();
    registry.add(APP_LAUNCHES_TOTAL, MAX_COUNT, &[]).unwrap();
    registry.add(APP_LAUNCHES_TOTAL, 5.0, &[]).unwrap();
    assert_eq!(registry.drain()[0].value, MAX_COUNT);
}

#[test]
fn histogram_samples_land_in_the_first_bucket_that_holds_them() {
    let registry = Registry::default();
    let labels = [("outcome", "ok")];
    let name = APP_CLOUD_REQUEST_DURATION_SECONDS;
    let bounds = DEFINITIONS.iter().find(|d| d.name == name).unwrap().buckets;
    registry.observe(name, 0.0, &labels).unwrap(); // first bucket
    registry.observe(name, bounds[1], &labels).unwrap(); // a bound is inclusive, as in Prometheus
    registry
        .observe(name, bounds[bounds.len() - 1] + 1.0, &labels)
        .unwrap(); // overflow
    let sample = registry.drain().remove(0);
    assert_eq!(sample.buckets.len(), bounds.len() + 1);
    assert_eq!(
        (
            sample.buckets[0],
            sample.buckets[1],
            sample.buckets[bounds.len()]
        ),
        (1, 1, 1)
    );
    assert!((sample.sum - (bounds[1] + bounds[bounds.len() - 1] + 1.0)).abs() < 1e-9);
}

#[test]
fn merge_validates_what_other_processes_send() {
    let registry = Registry::default();
    let good = Sample {
        name: APP_LAUNCHES_TOTAL.into(),
        labels: Default::default(),
        value: 2.0,
        buckets: vec![],
        sum: 0.0,
    };
    registry.merge(&good).unwrap();
    registry.merge(&good).unwrap();
    assert_eq!(registry.drain()[0].value, 4.0);

    let wrong_buckets = Sample {
        name: APP_CLOUD_REQUEST_DURATION_SECONDS.into(),
        labels: [("outcome".to_owned(), "ok".to_owned())].into(),
        value: 0.0,
        buckets: vec![1],
        sum: 1.0,
    };
    assert_eq!(registry.merge(&wrong_buckets), Err(Refusal::BucketMismatch));
    let unknown = Sample {
        name: "exec_app_nope_total".into(),
        ..good.clone()
    };
    assert_eq!(registry.merge(&unknown), Err(Refusal::UnknownMetric));
    let zero = Sample { value: 0.0, ..good };
    assert_eq!(registry.merge(&zero), Err(Refusal::InvalidValue));
    assert!(registry.is_empty());
}

#[test]
fn recording_is_off_until_enabled_and_opting_out_discards_what_was_held() {
    let _turn = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    set_enabled(false);
    inc(APP_LAUNCHES_TOTAL, &[]);
    assert!(drain().is_none(), "a disabled process must collect nothing");

    set_enabled(true);
    inc(APP_LAUNCHES_TOTAL, &[]);
    set_enabled(false);
    assert!(
        drain().is_none(),
        "opting out must discard pending data, not upload it"
    );
}

#[test]
fn a_failed_upload_is_restored_and_merges_with_newer_records() {
    let _turn = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    set_enabled(true);
    inc(APP_LAUNCHES_TOTAL, &[]);
    let batch = drain().expect("one launch recorded");
    inc(APP_LAUNCHES_TOTAL, &[]);
    absorb(&batch);
    let merged = drain().expect("restored and new records");
    assert_eq!(merged.samples[0].value, 2.0);
    set_enabled(false);
}

#[test]
fn a_refused_global_record_is_counted_not_panicked() {
    let _turn = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    set_enabled(true);
    let before = refused_count();
    inc("exec_app_not_real_total", &[]);
    assert_eq!(refused_count(), before + 1);
    assert!(drain().is_none());
    set_enabled(false);
}

static WAKES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

#[test]
fn the_shell_is_woken_once_per_dirty_interval_and_never_while_idle() {
    let _turn = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    on_dirty(|| {
        WAKES.fetch_add(1, Ordering::SeqCst);
    });
    set_enabled(true);
    let _ = drain();
    let before = WAKES.load(Ordering::SeqCst);
    inc(APP_LAUNCHES_TOTAL, &[]);
    inc(APP_LAUNCHES_TOTAL, &[]);
    assert_eq!(
        WAKES.load(Ordering::SeqCst),
        before + 1,
        "many records in one interval wake once"
    );
    let _ = drain();
    assert_eq!(
        WAKES.load(Ordering::SeqCst),
        before + 1,
        "draining wakes nobody"
    );
    inc(APP_LAUNCHES_TOTAL, &[]);
    assert_eq!(
        WAKES.load(Ordering::SeqCst),
        before + 2,
        "the next interval wakes again"
    );
    inc("exec_app_not_real_total", &[]);
    set_enabled(false);
    inc(APP_LAUNCHES_TOTAL, &[]);
    assert_eq!(
        WAKES.load(Ordering::SeqCst),
        before + 2,
        "a refused or disabled record wakes nobody"
    );
}

#[test]
fn record_dispatches_by_kind_and_refuses_unknown_names() {
    let _turn = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    set_enabled(true);
    let _ = drain();
    let before = refused_count();
    record(APP_LAUNCHES_TOTAL, 1.0, &[]);
    record(
        APP_CLOUD_REQUEST_DURATION_SECONDS,
        0.2,
        &[("outcome", "ok")],
    );
    record("exec_app_not_real_total", 1.0, &[]);
    let batch = drain().unwrap();
    assert_eq!(batch.samples.len(), 2);
    assert_eq!(refused_count(), before + 1);
    set_enabled(false);
}

#[test]
fn stale_consent_epoch_cannot_drain_or_restore_after_opt_out_then_in() {
    let _turn = GLOBAL.lock().unwrap_or_else(|e| e.into_inner());
    set_enabled(true);
    let epoch = consent_epoch().unwrap();
    inc(APP_LAUNCHES_TOTAL, &[]);
    let old = drain_for_epoch(epoch).unwrap();
    set_enabled(false);
    set_enabled(true);
    inc(APP_LAUNCHES_TOTAL, &[]);
    assert!(!is_current_epoch(epoch));
    assert!(drain_for_epoch(epoch).is_none());
    assert!(!absorb_for_epoch(&old, epoch));
    let current = consent_epoch().unwrap();
    let fresh = drain_for_epoch(current).unwrap();
    assert_eq!(fresh.samples[0].value, 1.0);
    assert!(absorb_for_epoch(&fresh, current));
    assert_eq!(drain().unwrap().samples[0].value, 1.0);
    set_enabled(false);
}
