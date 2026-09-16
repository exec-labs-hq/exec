---
name: repo-map
description: Inspect and regenerate repository service topology, dependency graphs, and symbol maps.
---

# Skill: Repository Context & Topology Map

Use to inspect service dependencies, blast radius, and layer boundaries.

## Reference Maps

- System Service Map: `docs/agent-context/service-map.md`
- Dependency & Blast Radius Map: `docs/agent-context/dependency-map.md`

## Regeneration Command

Regenerate machine-readable repository context:
```bash
node scripts/generate-agent-context.mjs
```

Validate consistency:
```bash
node scripts/validate-agent-context.mjs
```
