---
name: refactoring-giant-files
description: Procedure for safely decomposing files exceeding 300-500 lines into cohesive, single-responsibility modules.
---

# Skill: Refactoring Monolithic Files

Use when decomposing files approaching or exceeding 300 lines.

## Decomposition Strategy

1. **Map Inward and Outward Dependencies:** Identify what imports the monolithic file, and what it imports.
2. **Extract Pure Functions First:** Extract formatters, mathematical helpers, type definitions, and pure validation logic into standalone modules.
3. **Extract State Management & Effects:**
   - In React: extract hooks (`use<Feature>State.ts`).
   - In Rust/Go: extract inner service structs or strategy modules.
4. **Decompose Presentation / Views:** Split containers into focused child components (< 150 lines each).
5. **Verify No Regression:** Run local unit tests and verification gates after each incremental split. Don't run all of the test cases all at the same time while checking or testing the feature. Instead, run specific test cases that you actually changed, you have actually created, or the files that you have actually changed. This will actually save a lot of time.
