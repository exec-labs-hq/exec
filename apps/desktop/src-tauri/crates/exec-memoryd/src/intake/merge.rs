//! Deterministic line merging for an agent-selected append.

use std::collections::HashSet;

use crate::fingerprint::line_fingerprint;

pub fn merge_lines(existing: &[String], incoming: &[String]) -> (Vec<String>, Vec<String>) {
    let mut fingerprints: HashSet<String> =
        existing.iter().map(|line| line_fingerprint(line)).collect();
    let mut merged = existing.to_vec();
    let mut added = Vec::new();
    for line in incoming {
        if fingerprints.insert(line_fingerprint(line)) {
            merged.push(line.clone());
            added.push(line.clone());
        }
    }
    (merged, added)
}
