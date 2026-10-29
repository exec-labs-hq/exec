//! From an item's `role` or `spec` to the one role a worker will run as.
//!
//! Pure: the caller loads the role directory and agent readiness first, so the
//! same function serves the engine, the tests, and later a cloud control plane.
//! Guards run in a fixed order and the first failure wins, each with a stable code.

mod candidates;
mod error;

use std::collections::BTreeMap;

use serde_json::Value;

use candidates::not_offered;
pub use candidates::{cannot_enforce, AgentView, EligibilityView, ModelView};
pub use error::RoleError;

use super::adhoc_spec::{self, AdhocSpec};
use super::role_snapshot::{sha256_hex, RoleSnapshot, RoleSource, SNAPSHOT_MAX_BYTES};
use super::types::SwarmIsolation;
use super::worktree_swarm::is_commit_id;
use crate::cloud_api::orchestration::{Role, RoleCandidate};
use crate::store::orchestration::MutationCapability;

/// The most role slugs an `unknown_role` refusal lists.
const VALID_SLUGS_SHOWN: usize = 20;

#[derive(Debug, Clone, Copy)]
pub struct CallerFacts {
    pub depth: i64,
    pub worktree_depth: i64,
    pub can_delegate: bool,
    pub mutation: MutationCapability,
}

#[derive(Debug, Clone, Copy)]
pub struct RolePolicy {
    pub delegation_enabled: bool,
    pub rsi_swarm_enabled: bool,
    pub max_depth: i64,
    pub max_worktree_depth: i64,
}

/// The roles a caller may name, loaded before resolving.
#[derive(Debug, Clone, Default)]
pub struct RoleDirectory {
    pub builtin: Vec<Role>,
    pub organization: Vec<Role>,
    /// Skill bodies by skill id, for the Settings roles that carry a skill.
    pub skill_bodies: BTreeMap<String, String>,
}

pub struct ResolveInput<'a> {
    /// The item's name, which labels an on-the-fly worker that gave no label.
    pub item_name: &'a str,
    pub role: Option<&'a str>,
    pub spec: Option<&'a Value>,
    /// The agent a role item asks for, among the role's own candidates. A spec
    /// names its agent itself, so this must be `None` beside a `spec`.
    pub agent: Option<&'a str>,
    pub isolation: SwarmIsolation,
    pub base_commit_sha: Option<&'a str>,
    pub caller: &'a CallerFacts,
    pub policy: &'a RolePolicy,
    pub directory: &'a RoleDirectory,
    pub eligibility: &'a EligibilityView,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    pub snapshot: RoleSnapshot,
    pub snapshot_json: String,
    pub snapshot_sha256: String,
}

/// A role before readiness and limits are applied.
struct Draft {
    source: RoleSource,
    role_id: String,
    slug: String,
    name: String,
    summary: String,
    instructions: String,
    mutation: MutationCapability,
    planner: bool,
    can_delegate: bool,
    skill_body: Option<String>,
    candidates: Vec<RoleCandidate>,
}

pub fn resolve_worker_spec(input: &ResolveInput<'_>) -> Result<Resolved, RoleError> {
    let (policy, caller) = (input.policy, input.caller);
    if !policy.delegation_enabled {
        return Err(RoleError::DelegationDisabled);
    }
    let isolated = input.isolation == SwarmIsolation::Worktree;
    if isolated && !policy.rsi_swarm_enabled {
        return Err(RoleError::RsiSwarmDisabled);
    }
    if isolated && caller.worktree_depth >= policy.max_worktree_depth {
        return Err(RoleError::NestedWorktreeNotAllowed);
    }
    if input
        .base_commit_sha
        .is_some_and(|sha| !isolated || !is_commit_id(sha))
    {
        return Err(RoleError::InvalidArguments("baseCommitSha"));
    }
    let mut draft = match (input.role, input.spec) {
        (Some(role), None) => {
            let mut draft = find_role(role, input.directory)?;
            if let Some(agent) = input.agent {
                candidates::restrict_to_agent(&mut draft, agent, input.eligibility)?;
            }
            draft
        }
        (None, Some(_)) if input.agent.is_some() => {
            return Err(RoleError::InvalidArguments("agent"))
        }
        (None, Some(spec)) => adhoc_draft(spec, input)?,
        _ => return Err(RoleError::InvalidArguments("role")),
    };
    if caller.mutation == MutationCapability::ReadOnly
        && (draft.mutation == MutationCapability::Mutating || isolated)
    {
        return Err(RoleError::ExceedsParent);
    }
    if draft.can_delegate {
        if !caller.can_delegate {
            return Err(RoleError::ExceedsParent);
        }
        if caller.depth + 1 >= policy.max_depth {
            return Err(RoleError::DepthExceeded);
        }
    }
    draft.candidates = candidates::eligible(&draft, input.eligibility).map_err(|error| {
        match (input.agent, error) {
            // The one agent asked for was dropped as unready: say why.
            (Some(agent), RoleError::NoEligibleAgent) => not_offered(agent, input.eligibility),
            (_, error) => error,
        }
    })?;
    let snapshot = RoleSnapshot {
        source: draft.source,
        role_id: draft.role_id,
        slug: draft.slug,
        name: draft.name,
        summary: draft.summary,
        instructions: draft.instructions,
        mutation: draft.mutation,
        isolation: input.isolation,
        base_commit_sha: input.base_commit_sha.map(str::to_string),
        planner: draft.planner,
        can_delegate: draft.can_delegate,
        skill_body: draft.skill_body,
        candidates: candidates::to_snapshot(&draft.candidates),
    };
    let snapshot_json = snapshot.canonical_json();
    if snapshot_json.len() > SNAPSHOT_MAX_BYTES {
        return Err(RoleError::PromptTooLarge {
            bytes: snapshot_json.len(),
            max_bytes: SNAPSHOT_MAX_BYTES,
        });
    }
    let snapshot_sha256 = sha256_hex(&snapshot_json);
    Ok(Resolved {
        snapshot,
        snapshot_json,
        snapshot_sha256,
    })
}

/// A built-in role, then an organization role, by id, slug, or display name.
fn find_role(name: &str, directory: &RoleDirectory) -> Result<Draft, RoleError> {
    let lists = [
        (&directory.builtin, RoleSource::Builtin),
        (&directory.organization, RoleSource::Settings),
    ];
    // The catalog shows a role by its display name, so a lead naturally passes that. An exact
    // id or slug always wins; the name is the fallback so it can never shadow one.
    let found = lists
        .into_iter()
        .find_map(|(roles, source)| {
            roles
                .iter()
                .find(|role| role.id == name || role.slug == name)
                .map(|role| (role, source))
        })
        .or_else(|| {
            lists.into_iter().find_map(|(roles, source)| {
                roles
                    .iter()
                    .find(|role| role.name.trim().eq_ignore_ascii_case(name.trim()))
                    .map(|role| (role, source))
            })
        });
    let Some((role, source)) = found else {
        let valid = directory
            .builtin
            .iter()
            .chain(&directory.organization)
            .map(|role| role.slug.clone())
            .take(VALID_SLUGS_SHOWN)
            .collect();
        return Err(RoleError::UnknownRole { valid });
    };
    Ok(Draft {
        source,
        role_id: role.id.clone(),
        slug: role.slug.clone(),
        name: role.name.clone(),
        summary: role.summary.clone(),
        instructions: role.instructions.clone(),
        mutation: MutationCapability::parse(&role.mutation_capability),
        planner: role.planner_capability,
        can_delegate: role.planner_capability || role.can_delegate,
        skill_body: role
            .skill_id
            .as_ref()
            .and_then(|id| directory.skill_bodies.get(id).cloned()),
        candidates: role.candidates.clone(),
    })
}

/// An on-the-fly worker. Its id comes from its own content, so a replay is the same role.
fn adhoc_draft(spec: &Value, input: &ResolveInput<'_>) -> Result<Draft, RoleError> {
    let AdhocSpec {
        label,
        summary,
        instructions,
        primary,
        mutation,
        can_delegate,
        fallback,
    } = adhoc_spec::parse(spec).map_err(|error| RoleError::InvalidSpec { field: error.field })?;
    candidates::check_spec_shape(&primary, fallback.as_ref(), input.eligibility)?;
    let default_mutation = match input.isolation {
        SwarmIsolation::Worktree => MutationCapability::Mutating,
        SwarmIsolation::Shared => MutationCapability::ReadOnly,
    };
    let candidates = [Some(primary), fallback]
        .into_iter()
        .flatten()
        .zip(0..)
        .map(|(choice, position)| candidates::candidate_of(choice, position, input.eligibility))
        .collect();
    let mut draft = Draft {
        source: RoleSource::Adhoc,
        role_id: String::new(),
        slug: "adhoc".to_string(),
        name: label.unwrap_or_else(|| input.item_name.to_string()),
        summary: summary.unwrap_or_default(),
        instructions,
        mutation: mutation.unwrap_or(default_mutation),
        planner: false,
        can_delegate,
        skill_body: None,
        candidates,
    };
    draft.role_id = format!("adhoc_{}", &content_hash(&draft, input)[..12]);
    Ok(draft)
}

/// The hash of everything that defines the worker, with the id left blank.
fn content_hash(draft: &Draft, input: &ResolveInput<'_>) -> String {
    RoleSnapshot {
        source: draft.source,
        role_id: String::new(),
        slug: draft.slug.clone(),
        name: draft.name.clone(),
        summary: draft.summary.clone(),
        instructions: draft.instructions.clone(),
        mutation: draft.mutation,
        isolation: input.isolation,
        base_commit_sha: input.base_commit_sha.map(str::to_string),
        planner: false,
        can_delegate: draft.can_delegate,
        skill_body: None,
        candidates: candidates::to_snapshot(&draft.candidates),
    }
    .sha256()
}
