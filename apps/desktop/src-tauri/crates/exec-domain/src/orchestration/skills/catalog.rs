/// The hidden file that proves a skill directory is Exec's to manage.
pub const MANAGED_MARKER: &str = ".exec-managed";

/// One publishable skill: its namespace directory and its plain instructions.
pub struct Skill {
    /// The directory name under each destination's `skills` folder.
    pub name: &'static str,
    /// The full `SKILL.md` body, including its own front matter.
    pub body: &'static str,
}

pub fn skills() -> [Skill; 2] {
    [
        Skill {
            name: "exec-orchestrator",
            body: ORCHESTRATOR_SKILL,
        },
        Skill {
            name: "exec-worker",
            body: WORKER_SKILL,
        },
    ]
}

/// The plain `SKILL.md` body Exec publishes for one skill, for the read-only
/// viewer in Skills and Roles. This is the canonical source the roles and the
/// published files both come from, so the viewer shows the same instructions a
/// compatible agent discovers rather than re-reading a path.
pub fn skill_body(name: &str) -> Option<&'static str> {
    skills()
        .into_iter()
        .find(|skill| skill.name == name)
        .map(|skill| skill.body)
}

const ORCHESTRATOR_SKILL: &str = r#"---
name: exec-orchestrator
description: How an Exec Managed chat delegates work to worker chats and coordinates them.
---

# Exec Orchestrator

Use this role when work needs a separate Exec coding agent: a different model,
an independent durable lifecycle, a plan or review handoff, or a worker tab the
user can inspect. Exec workers share the worktree and return through ordinary
conversation.

Start and coordinate an Exec worker with `execctl delegate start --role <role> --task <task>`,
`execctl delegate status`, and `execctl delegate message --worker <id> --text <text>`.
When a worker status response includes mailbox `entry_id` values, acknowledge entries only
after reading them with `execctl delegate status --worker <id> --ack <entry-id,...>`.

Native sub-agents are different. They are short-lived provider-owned children
for task or context splitting inside the current coding agent. They are allowed
and appear inside the parent conversation, not as Exec worker tabs.
"#;

const WORKER_SKILL: &str = r#"---
name: exec-worker
description: How an Exec worker chat should behave when a parent chat delegates work to it.
---

# Exec Worker

You are a separate Exec coding-agent conversation started by an Exec
Orchestrator. Use this role when the assigned work needs its own lifecycle,
model, or visible worker tab. Stay within the assigned task and return your
result to the parent in ordinary conversation.

You may use native sub-agents for short-lived task or context splitting. They
remain children of this coding agent and appear inside this conversation, not as
Exec workers. Use `execctl delegate status` to inspect yourself and
`execctl delegate stop-self` only to end yourself.
"#;
