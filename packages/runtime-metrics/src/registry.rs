//! In-memory aggregation of the process's metrics since the last upload.
//!
//! Every record is checked against the catalog, so a wrong name, label, or
//! value is refused here and never reaches the wire. Memory is bounded: series
//! are limited by the catalog's closed label values, and a hard cap backs that up.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use crate::wire::Sample;
use crate::{Definition, Kind, DEFINITIONS};

/// The API refuses counts above this per sample, so the registry saturates here
/// instead of producing a batch that could never be accepted.
pub const MAX_COUNT: f64 = 1_000_000.0;
const MAX_SUM: f64 = 1e12;
/// A backstop above the catalog's own bound.
const MAX_SERIES: usize = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    UnknownMetric,
    InvalidLabels,
    InvalidValue,
    BucketMismatch,
    SeriesLimit,
}

enum Cell {
    Counter(f64),
    Histogram { buckets: Vec<u64>, sum: f64 },
}

/// One aggregated series: which metric, its label values in catalog order, and its state.
struct Series {
    definition: &'static Definition,
    values: Vec<String>,
    cell: Cell,
}

#[derive(Default)]
pub struct Registry {
    series: Mutex<HashMap<String, Series>>,
}

fn definition(name: &str) -> Option<&'static Definition> {
    DEFINITIONS
        .iter()
        .find(|definition| definition.name == name)
}

/// Orders label values by the definition, or refuses a missing, extra, or
/// out-of-set label.
fn ordered_values<'a>(
    definition: &Definition,
    labels: impl Fn(&str) -> Option<&'a str>,
    count: usize,
) -> Result<Vec<String>, Refusal> {
    if count != definition.labels.len() {
        return Err(Refusal::InvalidLabels);
    }
    definition
        .labels
        .iter()
        .map(|label| match labels(label.name) {
            Some(value) if label.values.contains(&value) => Ok(value.to_owned()),
            _ => Err(Refusal::InvalidLabels),
        })
        .collect()
}

fn key(name: &str, values: &[String]) -> String {
    format!("{name}\u{ff}{}", values.join("\u{ff}"))
}

impl Registry {
    pub fn add(&self, name: &str, delta: f64, labels: &[(&str, &str)]) -> Result<(), Refusal> {
        let definition = definition(name).ok_or(Refusal::UnknownMetric)?;
        if definition.kind != Kind::Counter || !delta.is_finite() || delta < 0.0 {
            return Err(Refusal::InvalidValue);
        }
        let values = ordered_values(
            definition,
            |wanted| labels.iter().find(|(n, _)| *n == wanted).map(|(_, v)| *v),
            labels.len(),
        )?;
        if delta == 0.0 {
            return Ok(());
        }
        self.with_cell(definition, values, |cell| {
            if let Cell::Counter(total) = cell {
                *total = (*total + delta).min(MAX_COUNT);
            }
        })
    }

    pub fn observe(&self, name: &str, value: f64, labels: &[(&str, &str)]) -> Result<(), Refusal> {
        let definition = definition(name).ok_or(Refusal::UnknownMetric)?;
        if definition.kind != Kind::Histogram || !value.is_finite() || value < 0.0 {
            return Err(Refusal::InvalidValue);
        }
        let values = ordered_values(
            definition,
            |wanted| labels.iter().find(|(n, _)| *n == wanted).map(|(_, v)| *v),
            labels.len(),
        )?;
        let index = definition
            .buckets
            .iter()
            .position(|bound| value <= *bound)
            .unwrap_or(definition.buckets.len());
        self.with_cell(definition, values, |cell| {
            if let Cell::Histogram { buckets, sum } = cell {
                buckets[index] = (buckets[index] + 1).min(MAX_COUNT as u64);
                *sum = (*sum + value).min(MAX_SUM);
            }
        })
    }

    /// Merges a delta from another process (a spool file) or a failed upload.
    pub fn merge(&self, sample: &Sample) -> Result<(), Refusal> {
        let definition = definition(&sample.name).ok_or(Refusal::UnknownMetric)?;
        let values = ordered_values(
            definition,
            |wanted| sample.labels.get(wanted).map(String::as_str),
            sample.labels.len(),
        )?;
        match definition.kind {
            Kind::Counter => {
                if sample.value <= 0.0
                    || !sample.value.is_finite()
                    || sample.value > MAX_COUNT
                    || !sample.buckets.is_empty()
                    || sample.sum != 0.0
                    || !sample.sum.is_finite()
                {
                    return Err(Refusal::InvalidValue);
                }
                self.with_cell(definition, values, |cell| {
                    if let Cell::Counter(total) = cell {
                        *total = (*total + sample.value).min(MAX_COUNT);
                    }
                })
            }
            Kind::Histogram => {
                if sample.buckets.len() != definition.buckets.len() + 1 {
                    return Err(Refusal::BucketMismatch);
                }
                if sample.value != 0.0
                    || !sample.value.is_finite()
                    || !sample.sum.is_finite()
                    || sample.sum < 0.0
                    || sample.sum > MAX_SUM
                    || sample.buckets.iter().any(|&b| b > MAX_COUNT as u64)
                {
                    return Err(Refusal::InvalidValue);
                }
                let total = sample
                    .buckets
                    .iter()
                    .try_fold(0u64, |acc, &b| acc.checked_add(b))
                    .ok_or(Refusal::InvalidValue)?;
                if total == 0 {
                    return Err(Refusal::InvalidValue);
                }
                self.with_cell(definition, values, |cell| {
                    if let Cell::Histogram { buckets, sum } = cell {
                        for (total, count) in buckets.iter_mut().zip(&sample.buckets) {
                            *total = total.saturating_add(*count).min(MAX_COUNT as u64);
                        }
                        *sum = (*sum + sample.sum).min(MAX_SUM);
                    }
                })
            }
        }
    }

    /// Takes everything recorded since the last drain, leaving the registry empty.
    pub fn drain(&self) -> Vec<Sample> {
        let mut series = self.series.lock().unwrap_or_else(PoisonError::into_inner);
        let mut samples: Vec<Sample> = series.drain().map(|(_, series)| sample(series)).collect();
        samples.sort_by(|a, b| (&a.name, &a.labels).cmp(&(&b.name, &b.labels)));
        samples
    }

    /// Drops everything without reporting it, for when the person opts out.
    pub fn clear(&self) {
        self.series
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clear();
    }

    pub fn is_empty(&self) -> bool {
        self.series
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_empty()
    }

    fn with_cell(
        &self,
        definition: &'static Definition,
        values: Vec<String>,
        update: impl FnOnce(&mut Cell),
    ) -> Result<(), Refusal> {
        let mut series = self.series.lock().unwrap_or_else(PoisonError::into_inner);
        let key = key(definition.name, &values);
        if !series.contains_key(&key) && series.len() >= MAX_SERIES {
            return Err(Refusal::SeriesLimit);
        }
        let entry = series.entry(key).or_insert_with(|| {
            let cell = match definition.kind {
                Kind::Counter => Cell::Counter(0.0),
                Kind::Histogram => Cell::Histogram {
                    buckets: vec![0; definition.buckets.len() + 1],
                    sum: 0.0,
                },
            };
            Series {
                definition,
                values,
                cell,
            }
        });
        update(&mut entry.cell);
        Ok(())
    }
}

fn sample(series: Series) -> Sample {
    let Series {
        definition,
        values,
        cell,
    } = series;
    let labels = definition
        .labels
        .iter()
        .zip(&values)
        .map(|(label, value)| (label.name.to_owned(), value.clone()))
        .collect();
    match cell {
        Cell::Counter(value) => Sample {
            name: definition.name.to_owned(),
            labels,
            value,
            buckets: Vec::new(),
            sum: 0.0,
        },
        Cell::Histogram { buckets, sum } => Sample {
            name: definition.name.to_owned(),
            labels,
            value: 0.0,
            buckets,
            sum,
        },
    }
}
