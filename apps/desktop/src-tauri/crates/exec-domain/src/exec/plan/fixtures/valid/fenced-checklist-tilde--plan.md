---
exec: plan/v1
id: EXE-42
kind: feature
status: planned
title: Ignore tilde-fenced checklist examples before the real section
summary: Only the unfenced checklist section contributes items
updated: 2026-10-02T14:02:00Z
---

> Human approval required. Not approved yet.

## Outcome

Show an example first, then track the real work below.

~~~markdown
## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [ ] C1 Example step
~~~

## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [ ] C1 Real step
