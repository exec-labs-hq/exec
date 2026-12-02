//! Read the frozen role used to choose a retry candidate.

use rusqlite::{params, OptionalExtension};

use crate::cloud_api::orchestration::{Role, RoleCandidate};
use crate::orchestration::role_snapshot::{RoleSnapshot, RoleSource};
use crate::store::Store;

impl Store {
    /// Read the frozen role snapshot of a worker, if one was persisted at delegation time.
    pub fn worker_snapshot_role(&self, worker_id: &str) -> Result<Option<Role>, String> {
        let snapshot_json: Option<Option<String>> = self
            .lock_connection()?
            .query_row(
                "SELECT role_snapshot_json FROM orchestration_workers WHERE id = ?1",
                params![worker_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(snapshot_json
            .flatten()
            .and_then(|json| RoleSnapshot::from_json(&json).ok())
            .map(role_from_snapshot))
    }
}

fn role_from_snapshot(snapshot: RoleSnapshot) -> Role {
    let instructions = match snapshot
        .skill_body
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(skill) if snapshot.instructions.trim().is_empty() => skill.to_string(),
        Some(skill) => format!("{}\n\n{skill}", snapshot.instructions.trim()),
        None => snapshot.instructions,
    };
    Role {
        id: snapshot.role_id,
        built_in: snapshot.source == RoleSource::Builtin,
        slug: snapshot.slug,
        name: snapshot.name,
        summary: snapshot.summary,
        instructions,
        mutation_capability: snapshot.mutation.as_str().to_string(),
        planner_capability: snapshot.planner,
        can_delegate: snapshot.can_delegate,
        skill_id: None,
        candidates: snapshot
            .candidates
            .into_iter()
            .map(|c| RoleCandidate {
                position: c.position,
                interface_mode: c.mode,
                harness_id: c.agent,
                model_id: c.model,
                model_effort: c.effort,
            })
            .collect(),
        route_customized: false,
        route_degraded: false,
    }
}

#[cfg(test)]
mod tests;
