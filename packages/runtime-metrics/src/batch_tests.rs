use super::*;

fn outcome_histogram(buckets: Vec<u64>, sum: f64, value: f64) -> Sample {
    Sample {
        name: APP_CLOUD_REQUEST_DURATION_SECONDS.into(),
        labels: [("outcome".to_owned(), "ok".to_owned())].into(),
        value,
        buckets,
        sum,
    }
}

fn bucket_len() -> usize {
    DEFINITIONS
        .iter()
        .find(|d| d.name == APP_CLOUD_REQUEST_DURATION_SECONDS)
        .unwrap()
        .buckets
        .len()
        + 1
}

#[test]
fn add_zero_delta_is_silently_skipped_without_creating_series_or_marking_dirty() {
    let registry = Registry::default();
    registry.add(APP_LAUNCHES_TOTAL, 0.0, &[]).unwrap();
    assert!(
        registry.is_empty(),
        "a zero counter delta must not allocate or emit a zero sample"
    );
    assert_eq!(
        registry.add(APP_CLOUD_REQUESTS_TOTAL, 0.0, &[("outcome", "nope")]),
        Err(Refusal::InvalidLabels)
    );
    assert_eq!(
        registry.add(APP_LAUNCHES_TOTAL, -0.1, &[]),
        Err(Refusal::InvalidValue)
    );
    assert_eq!(
        registry.add(APP_LAUNCHES_TOTAL, f64::INFINITY, &[]),
        Err(Refusal::InvalidValue)
    );
}

#[test]
fn merge_rejects_overflowing_buckets_excess_sums_and_cross_kind_fields_without_panicking() {
    let registry = Registry::default();
    let len = bucket_len();

    // Fuzz-style adversarial bucket vectors, including u64::MAX pairs and mixed bounds.
    let bad_bucket_vectors = [
        vec![u64::MAX; len],
        {
            let mut b = vec![0; len];
            b[0] = u64::MAX;
            b[1] = 1;
            b
        },
        {
            let mut b = vec![0; len];
            b[0] = MAX_COUNT as u64 + 1;
            b
        },
        vec![0; len],
    ];
    for buckets in bad_bucket_vectors {
        assert_eq!(
            registry.merge(&outcome_histogram(buckets, 1.0, 0.0)),
            Err(Refusal::InvalidValue)
        );
    }

    let mut valid_buckets = vec![0; len];
    valid_buckets[0] = 1;
    for bad_sum in [-1.0, f64::NAN, f64::INFINITY, 1e12 + 1.0] {
        assert_eq!(
            registry.merge(&outcome_histogram(valid_buckets.clone(), bad_sum, 0.0)),
            Err(Refusal::InvalidValue)
        );
    }
    for bad_hist_value in [1.0, -1.0, f64::NAN] {
        assert_eq!(
            registry.merge(&outcome_histogram(
                valid_buckets.clone(),
                1.0,
                bad_hist_value
            )),
            Err(Refusal::InvalidValue)
        );
    }

    for (val, sum) in [
        (1.0, 2.0),
        (1.0, -0.5),
        (1.0, f64::NAN),
        (MAX_COUNT + 1.0, 0.0),
    ] {
        let bad_counter = Sample {
            name: APP_LAUNCHES_TOTAL.into(),
            labels: Default::default(),
            value: val,
            buckets: vec![],
            sum,
        };
        assert_eq!(registry.merge(&bad_counter), Err(Refusal::InvalidValue));
    }
    assert!(registry.is_empty());
}

#[test]
fn chunk_samples_respects_both_sample_count_and_serialized_byte_bounds() {
    assert!(chunk_samples(&[]).is_empty());

    let many: Vec<Sample> = (0..600)
        .map(|i| Sample {
            name: AGENT_SESSION_OPERATIONS_TOTAL.into(),
            labels: [
                ("harness".into(), format!("claude_code_{i:04}")),
                ("operation".into(), "create".into()),
                (
                    "outcome".into(),
                    "native_protocol_error_with_long_padding_for_byte_budget".into(),
                ),
            ]
            .into(),
            value: (i + 1) as f64,
            buckets: vec![],
            sum: 0.0,
        })
        .collect();

    let chunks = chunk_samples(&many);
    assert!(
        chunks.len() >= 3,
        "expected >= 3 chunks, got {}",
        chunks.len()
    );
    let mut round_tripped = 0usize;
    for chunk in &chunks {
        assert!(!chunk.samples.is_empty());
        assert!(chunk.samples.len() <= MAX_BATCH_SAMPLES);
        let encoded = serde_json::to_vec(chunk).unwrap();
        assert!(
            encoded.len() <= MAX_CHUNK_BYTES,
            "chunk byte length {} exceeded {}",
            encoded.len(),
            MAX_CHUNK_BYTES
        );
        round_tripped += chunk.samples.len();
    }
    assert_eq!(round_tripped, many.len());
}
