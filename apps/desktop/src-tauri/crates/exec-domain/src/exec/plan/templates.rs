//! Plan folder templates, shared by the host (which creates `plan.md`) and the
//! planning skill (which publishes them for the agent driver).
//!
//! Headers use `{{id}}`, `{{kind}}`, `{{title}}`, `{{summary}}`, and `{{updated}}`.

pub(crate) const PLAN_TEMPLATE: &str = r####"---
exec: plan/v1
id: {{id}}
kind: {{kind}}
status: drafting
title: {{title}}
summary: {{summary}}
updated: {{updated}}
---

> Human approval required. Not approved yet.

# Plan: <observable outcome>

## Outcome

- Outcome: <what changes and for whom>
- Out of scope: <what remains outside this plan>

## Evidence

| Surface | Current behavior | Change driver |
| --- | --- | --- |
| `<path>` | <observed fact> | <why it matters> |

## Flow

```text
[entry] -> [current boundary] -> [changed behavior] -> [observable proof]
```

## Ordered changes

1. `<path>: <symbol>` - <smallest change>. Proof: <test or observable check>.
2. `<path>: <symbol>` - <dependent change>. Proof: <test or observable check>.

## Validation

- `<command or scenario>` - <what it proves>.

## Risks / decisions

- <only material risk, compatibility boundary, or unresolved question>

## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [ ] C1 <first verifiable step>
"####;

pub(crate) const TECHNICAL_PRD_TEMPLATE: &str = r####"---
exec: doc/v1
id: {{id}}
kind: technical-prd
status: drafting
title: {{title}}
summary: {{summary}}
updated: {{updated}}
---

# Technical PRD: <decision>

## Decision

<One sentence describing the chosen technical boundary.>

## Current evidence

| Path / contract | Current fact | Consequence |
| --- | --- | --- |
| `<path>` | <observed behavior> | <required handling> |

## Proposed flow

```text
[input] -> [validation] -> [owner] -> [durable state] -> [observable result]
```

## Invariants and compatibility

- <must always remain true>
- <migration, rollback, failure, or security behavior>

## Verification

- <targeted automated test and end-to-end evidence>

## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [ ] C1 <first verifiable step>
"####;

pub(crate) const DESIGN_PRD_TEMPLATE: &str = r####"---
exec: doc/v1
id: {{id}}
kind: design-prd
status: drafting
title: {{title}}
summary: {{summary}}
updated: {{updated}}
---

# Design PRD: <experience>

## User outcome

<What a person can now understand or complete.>

## States

| State | Entry | UI behavior | Exit / recovery |
| --- | --- | --- | --- |
| Default | <trigger> | <visible controls> | <next action> |

## Interaction flow

```text
[intent] -> [input] -> [feedback] -> [success or recoverable error]
```

## Responsive and accessibility constraints

- <mobile or narrow-layout rule>
- <keyboard, focus, screen-reader, or motion rule>

## Visual verification

- <specific desktop and mobile scenario>

## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [ ] C1 <first verifiable step>
"####;

pub(crate) const DECISION_TEMPLATE: &str = r####"---
exec: doc/v1
id: {{id}}
kind: decision
status: drafting
title: {{title}}
summary: {{summary}}
updated: {{updated}}
---

# Decision: <what was decided and why>

## Context

<situation that forced the choice>

## Decision

<what was decided and why>

## Consequences

- <what is now easier or harder>

## Alternatives

- <rejected option and why>
"####;

/// The header values every template shares.
pub(crate) struct HeaderValues<'a> {
    pub id: &'a str,
    pub kind: &'a str,
    pub title: &'a str,
    pub summary: &'a str,
    pub updated: &'a str,
}

/// Fill a template's header. Values are single-line text, already bounded by
/// the caller, so a value can never add or remove a header line.
pub(crate) fn render(template: &str, values: &HeaderValues<'_>) -> String {
    template
        .replace("{{id}}", values.id)
        .replace("{{kind}}", values.kind)
        .replace("{{title}}", values.title)
        .replace("{{summary}}", values.summary)
        .replace("{{updated}}", values.updated)
}
