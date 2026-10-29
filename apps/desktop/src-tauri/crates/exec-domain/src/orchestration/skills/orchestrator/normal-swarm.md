# Normal Swarm: Divide and Conquer in a Shared Worktree (`isolation: "shared"`)

In Normal Swarm (`isolation: "shared"`, the default), every worker operates inside your parent worktree and sees the same files.
Normal Swarm is the **default choice for 90%+ of multi-agent tasks**: use it whenever you have a multi-part task (parallel codebase mapping, multi-module feature implementation, or cross-service reviews) where workers either read in parallel or edit distinct files in stages.
(For simple questions, explanations, or small 1-3 file edits, do not spawn a swarm at all - handle them directly yourself.)

## The Golden Rule: Wide on Reads, Serialized on Writes

```text
READ-ONLY WORKERS (parallel)     api_map, ui_audit, security_review, test_runner   (up to window=8 at once)
                                          |
                                          v  (dependsOn attaches results automatically)
MUTATING WRITERS (serialized)    backend_writer  -->  frontend_writer              (1 holds write lease at a time)
                                          |
                                          v
READ-ONLY VERIFIER               final_check                                       (verifies tests & types)
```

- **Read-only workers (`mutation: "read_only"`)** never need the write lease. Up to `8` (or `window` up to `16`) run simultaneously alongside a writer.
- **Mutating workers (`mutation: "mutating"`)** require the parent worktree's single fenced write lease (`worktree_write_leases`).
- Only **1 agent at a time** holds the shared worktree's write lease. When you delegate two shared writers, the first starts immediately (`state: "starting"`) and takes the lease; the second queues automatically (`state: "queued"`, `reasonCode: "writer_busy"`, `waitingOn: "/root/<first_writer>"`) and starts as soon as the first writer finishes and its process exits.

## Coordinating your own edits with `orchestration_lease`

While you have active or queued workers in a shared worktree, **never edit files yourself without holding the lease**:

1. Call `orchestration_lease` with `{"action": "acquire", "reason": "Update shared route types"}`.
2. If it returns `held: true`, edit the files, then immediately call `orchestration_lease` with `{"action": "release"}`.
3. If it returns `isError: true` with `details.code: "lease_held"`, another worker (`details.holderPath`) is currently editing files. Do read-only work or call `orchestration_wait` until that worker finishes.
4. If you hold the parent lease and call `orchestration_delegate` with a `mutating` shared worker, Exec automatically releases your lease (`leaseReleased: true` in the delegate response) and hands the pen to the child writer.
5. A parent lease also auto-releases when your turn ends or 10 minutes after your last `acquire`.

## Automatic pipelines with `dependsOn`

You do not need to wake up between stages just to copy-paste a mapper's output into a writer's prompt.
Declare `dependsOn: ["<sibling_name>"]` in a single `orchestration_delegate` call:

- Dependent items start in `state: "blocked"`.
- As soon as every dependency finishes with `outcome: "ok"`, Exec automatically prepends an `INPUTS` section to the dependent worker's opening message containing each dependency's result summary (up to `2000` chars per dependency, `8000` chars total) and artifact references, then starts the dependent worker even while you are parked or idle.
- If a dependency fails (`outcome: "failed"`), dependents transition to `state: "failed"` with `reasonCode: "dependency_failed"` and Exec wakes you.

## Concrete Example 1: Single Agent Helper (`items: [1]`)

When you are implementing a feature yourself and want a fast, independent audit without stopping your own work:

```json
{
  "items": [
    {
      "name": "a11y_audit",
      "role": "reviewer",
      "isolation": "shared",
      "task": "Audit apps/desktop/ui/features/billing/ for raw hex colors, missing aria-labels, or non-Astryx border radii. Do not edit files. Return file:line findings."
    }
  ]
}
```

## Concrete Example 2: "Add Stripe Webhook + Update Billing UI" (4-Agent Normal Swarm)

Suppose the user asks to add a `customer.subscription.Updated` Stripe webhook in the Go API and display the new plan tier badge in the Desktop Billing UI.

```json
{
  "items": [
    {
      "name": "stripe_map",
      "role": "investigator",
      "isolation": "shared",
      "task": "Find where Stripe webhooks and subscription tiers are parsed and stored in services/api/internal/billing/ and how the Desktop UI fetches subscription status. Return exact file paths, struct names, and SQL queries."
    },
    {
      "name": "api_webhook",
      "role": "implementer",
      "isolation": "shared",
      "dependsOn": ["stripe_map"],
      "task": "Using stripe_map's findings, implement customer.subscription.updated handling in services/api/internal/billing/ and add a Go unit test. Own only services/api/internal/billing/. Done when `go test ./internal/billing/...` passes."
    },
    {
      "name": "billing_ui",
      "role": "implementer",
      "isolation": "shared",
      "dependsOn": ["api_webhook"],
      "task": "Update apps/desktop/ui/features/billing/ to display the updated subscription tier badge using Astryx tokens (rounded-sm, no raw hex). Own only apps/desktop/ui/features/billing/. Done when the billing component Vitest test passes."
    },
    {
      "name": "security_review",
      "role": "reviewer",
      "isolation": "shared",
      "dependsOn": ["api_webhook", "billing_ui"],
      "task": "Verify webhook signature check, idempotency on replay, and UI token compliance across the changes from api_webhook and billing_ui."
    }
  ]
}
```

Why this structure works:
- `stripe_map` runs first (read-only).
- `api_webhook` and `billing_ui` are both `mutating` in the shared worktree. Ordering them with `dependsOn: ["api_webhook"]` ensures `billing_ui` sees the final API contract and never collides on the write lease.
- `security_review` runs automatically after both writers finish and checks the combined diff.

## Normal Swarm Do's and Don'ts

- **Do** assign explicit file ownership in every writer task ("Own only `services/api/internal/billing/`. Do not touch `apps/desktop/`").
- **Do** batch related edits into one clear writer task rather than spawning 10 tiny writers that wait in a single-file queue.
- **Do not** use `isolation: "shared"` when two writers must edit the **same files** at the same time to test competing ideas - use `isolation: "worktree"` (`rsi-swarm.md`) for that.
