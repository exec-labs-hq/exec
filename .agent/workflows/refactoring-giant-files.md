# Workflow: Decomposing Monolithic Files

This workflow guides agents in safely refactoring files that exceed the healthy line-count thresholds (300–500+ lines) into clean, maintainable modules without breaking existing behavior.

## Strategy: Safe Incremental Extraction

```text
1. Establish Test Baseline ──> 2. Identify Natural Seams ──> 3. Extract Leaf Helpers
                                                                    │
6. Run Verification Gates  <── 5. Extract Core Logic     <── 4. Extract Subcomponents
```

### 1. Establish Test Baseline First
- Before touching any line in a monolith, run the full test suite for the package.
- If coverage is thin on the module to be split, write a black-box test against the public API to lock down behavior.
- Ensure all tests are green.

### 2. Identify Natural Seams
Look for boundaries that can be detached cleanly:
- **Types & Interfaces:** Pure type declarations with no runtime side effects.
- **Pure Functions:** Formatters, mappers, validators, or calculations.
- **State & Lifecycle (React):** `useState`, `useEffect`, and event handlers that can move into a custom hook.
- **Sub-Views (React):** Independent layout regions (Header, Footer, Toolbar, ItemRow).
- **Sub-Commands (Rust/Go):** Individual command handlers or migration versions.

### 3. Step 1: Extract Leaf Types & Pure Helpers
- Create `types.ts` or `formatters.ts` in a feature folder.
- Move pure functions and export them.
- Import them back into the main file.
- Verify tests pass immediately.

### 4. Step 2: Extract Presentation Sub-Components
- Extract cohesive visual sub-elements into their own files (<200 lines each).
- Pass necessary state as explicit typed props.
- Keep the parent component as a clean composition orchestrator.
- Verify tests pass.

### 5. Step 3: Extract State Hooks / Domain Services
- Move the state machine or hook logic out of the view into `use<Feature>State.ts`.
- The view now simply calls the hook and renders the subcomponents.

### 6. Verification & Final Gate
- Run full verification gates:
  - `npm --prefix <pkg> run typecheck`
  - `npm --prefix <pkg> test`
- Inspect `git diff --stat` to verify that code was relocated cleanly rather than rewritten.
