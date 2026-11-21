---
exec: plan/v1
id: EXE-42
kind: decision
status: planned
title: Keep fenced checklist examples out of decision parsing
summary: Decision plans may quote literal checklist examples inside fenced blocks
updated: 2026-10-02T14:02:00Z
---

> Human approval required. Not approved yet.

## Outcome

Quote the checklist grammar without turning a decision plan into a checklist owner.

```md
## Checklist

<!-- exec-checklist:v1 agent-managed -->
- [ ] C1 Example
```
