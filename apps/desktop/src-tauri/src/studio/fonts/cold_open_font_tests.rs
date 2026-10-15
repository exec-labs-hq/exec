use super::*;

#[test]
fn qa_nested_collection_preserves_result_and_omits_invalid_data() {
    let (result, profile) = observe_qa(|| {
        let (nested, profile) = observe_qa(|| 41);
        assert!(profile.is_none());
        nested + 1
    });
    assert_eq!(result, 42);
    assert!(profile.is_none());
    assert_eq!(count(Counter::SourceAttempts), 0);
}

#[test]
fn qa_overlapping_timers_and_overflow_omit_data_without_panicking() {
    let (result, profile) = observe_qa(|| {
        let _first = Timer::begin(Phase::Metadata);
        let _second = Timer::begin(Phase::Normalize);
        42
    });
    assert_eq!(result, 42);
    assert!(profile.is_none());
    let (result, profile) = observe_qa(|| {
        record(Counter::SourceBytes, u64::MAX);
        record(Counter::SourceBytes, 1);
        42
    });
    assert_eq!(result, 42);
    assert!(profile.is_none());
}

#[test]
fn qa_complete_collection_retains_fixed_counts_and_settles_scope() {
    let (result, profile) = observe_qa(|| {
        record(Counter::SourceAttempts, 3);
        let _timer = Timer::begin(Phase::SourceRead);
        42
    });
    assert_eq!(result, 42);
    let value = profile.unwrap().try_json().unwrap();
    assert_eq!(value["counts"]["sourceAttempts"], 3);
    assert_eq!(value["timings"]["sourceRead"]["calls"], 1);
    assert_eq!(value["counts"].as_object().unwrap().len(), 13);
    assert_eq!(value["timings"].as_object().unwrap().len(), 8);
    assert_eq!(count(Counter::SourceAttempts), 0);
}
