//! Names and `dependsOn` across one delegate call.
//!
//! An item may wait on a sibling named in this call or in an earlier one. The
//! earlier ones already exist and cannot wait on this call's names, so a cycle
//! can only be made among the new items.

use std::collections::{BTreeMap, BTreeSet};

use super::refusal::ServiceRefusal;

/// One new item: its resolved name and the siblings it waits for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Node {
    pub name: String,
    pub depends_on: Vec<String>,
}

/// Check that names are unique and every dependency exists and is acyclic.
///
/// `existing` are the names of the parent's earlier children.
pub fn check(nodes: &[Node], existing: &BTreeSet<String>) -> Result<(), ServiceRefusal> {
    let mut seen = BTreeSet::new();
    for node in nodes {
        if existing.contains(&node.name) || !seen.insert(node.name.as_str()) {
            return Err(ServiceRefusal::new("duplicate_name")
                .with("name", node.name.clone())
                .with(
                    "hint",
                    "Give each of two identical items its own name or key.",
                ));
        }
    }
    for node in nodes {
        for dependency in &node.depends_on {
            if dependency == &node.name {
                return Err(ServiceRefusal::new("cycle").with("name", node.name.clone()));
            }
            if !seen.contains(dependency.as_str()) && !existing.contains(dependency) {
                return Err(ServiceRefusal::new("unknown_dependency")
                    .with("name", node.name.clone())
                    .with("dependsOn", dependency.clone()));
            }
        }
    }
    find_cycle(nodes)
}

/// Kahn's algorithm over the new items: whatever cannot be ordered is in a cycle.
fn find_cycle(nodes: &[Node]) -> Result<(), ServiceRefusal> {
    let new: BTreeSet<&str> = nodes.iter().map(|n| n.name.as_str()).collect();
    let mut waiting: BTreeMap<&str, BTreeSet<&str>> = nodes
        .iter()
        .map(|node| {
            let new_deps = node
                .depends_on
                .iter()
                .map(String::as_str)
                .filter(|d| new.contains(d))
                .collect();
            (node.name.as_str(), new_deps)
        })
        .collect();
    while let Some(ready) = waiting
        .iter()
        .find(|(_, deps)| deps.is_empty())
        .map(|(name, _)| *name)
    {
        waiting.remove(ready);
        for deps in waiting.values_mut() {
            deps.remove(ready);
        }
    }
    match waiting.keys().next() {
        None => Ok(()),
        Some(name) => Err(ServiceRefusal::new("cycle").with("name", *name)),
    }
}

#[cfg(test)]
#[path = "dependency_graph_tests.rs"]
mod tests;
