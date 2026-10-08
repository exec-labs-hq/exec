//! Folds reader results into the report the Console renders.

use super::*;

/// One reader's result for one enabled harness.
pub struct HarnessScan {
    pub spec: HarnessSpec,
    pub scan: ProviderScan,
}

/// Merges every file's buckets per harness, prices them, and orders the result
/// deterministically (day, harness, model).
pub fn build_report(
    scans: Vec<HarnessScan>,
    lookback_days: u16,
    generated_at: i64,
) -> CodingHarnessUsageReport {
    let mut merged: BTreeMap<(String, String, String), UsageAccumulator> = BTreeMap::new();
    let mut harnesses = Vec::with_capacity(scans.len());
    for HarnessScan { spec, scan } in scans {
        for file in scan.files {
            for ((day, model), accumulator) in file.buckets {
                merged
                    .entry((day, spec.id.clone(), model))
                    .or_default()
                    .merge(&accumulator);
            }
        }
        harnesses.push(HarnessUsageStatus {
            harness_id: spec.id,
            display_name: spec.display_name,
            status: scan.status.into(),
        });
    }
    harnesses.sort_by(|left, right| {
        left.display_name
            .cmp(&right.display_name)
            .then(left.harness_id.cmp(&right.harness_id))
    });
    let buckets = merged
        .into_iter()
        .map(|((day, harness_id, model), accumulator)| {
            let (cost_usd, unpriced_tokens) = price(&model, &accumulator);
            UsageBucket {
                day,
                harness_id,
                model: format_model_display_name(&model),
                tokens: (&accumulator.tokens).into(),
                cost_usd,
                unpriced_tokens,
            }
        })
        .collect();
    CodingHarnessUsageReport {
        generated_at,
        lookback_days,
        pricing_as_of: pricing::pricing_as_of(),
        harnesses,
        buckets,
    }
}

/// Harness-recorded cost is authoritative; the rest is estimated at list
/// price. Tokens with no known price are returned so the Console can say so
/// instead of presenting a low cost as complete.
fn price(model: &str, accumulator: &UsageAccumulator) -> (f64, u64) {
    let recorded = accumulator.reported_cost_microusd as f64 / 1_000_000.0;
    let remainder = accumulator
        .tokens
        .saturating_sub(&accumulator.reported_tokens);
    if remainder.processed() == 0 {
        return (recorded, 0);
    }
    match pricing::rate_for(model) {
        Some(rate) => (recorded + rate.cost_usd(&remainder), 0),
        None => (recorded, remainder.processed()),
    }
}

fn format_model_display_name(model: &str) -> String {
    let clean = model.trim();
    if clean.is_empty() || clean.eq_ignore_ascii_case("unknown") {
        return "Unknown model".to_string();
    }
    clean.rsplit('/').next().unwrap_or(clean).to_string()
}
