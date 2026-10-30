# Steering, Questions, Waiting, and Terminal Agents

## Hub-and-Spoke Messaging (`orchestration_send`)

One tool sends every message: `orchestration_send`.
Communication is strictly **Hub-and-Spoke** (`Parent <-> Direct Child`, `User -> Any Agent`). Sibling-to-sibling messages are forbidden and return `not_related`.

| `kind` | Sender -> Recipient | Authority | Effect |
|---|---|---|---|
| `status` | Child -> `parent` | `advisory` | Updates the child's declared milestone headline (coalesced per 5s). Never wakes the parent. |
| `question` | Child -> `parent` | `advisory` | Moves child state to `asking` and wakes the parent (or unparks `orchestration_wait`). |
| `answer` | Parent -> Child (with `re`) | `advisory` | Closes question `re` and delivers the answer live or wakes the waiting child. |
| `hint` | Parent -> Child (or `"children"`) | `advisory` | Shares a helpful fact discovered elsewhere without changing the child's core task. |
| `directive` | Parent -> Child (or `"children"`) | `directive` | Changes the child's task. With `interrupt: true`, cuts the child's active turn first. |
| `result` | Child -> `parent` | `advisory` | Records `outcome: "ok" \| "failed"` and optional `metrics`, moves child to `finishing`, and wakes the parent. |

Arguments to `orchestration_send`:
- `to`: `"parent"`, `"children"` (broadcasts to at most 64 direct children), a child `name` (`"api_map"`), or a descendant path (`"/root/api_map"`).
- `kind`: One of the six kinds above.
- `text`: `1..4000` characters. Only a `result` may be longer, up to `60000`, and is kept whole as a report. Put long diffs or tables in an artifact and pass its reference in `artifacts`.
- `re`: Message ID (`"m_..."`) being answered; required when `kind == "answer"`.
- `interrupt`: Boolean (allowed only on `kind == "directive"`).
- `outcome`: `"ok"` or `"failed"` (required on `kind == "result"`).
- `metrics`: Optional flat JSON object (`<= 4096` bytes, allowed on `kind == "result"`) carrying quantitative benchmark metrics (e.g., `{"p99_ns": 118, "bundle_kb": 41.2, "tests_passed": true}`).
- `artifacts`: Optional array of up to 8 artifact references (`<= 256` chars each).

## How messages reach a running agent (The 4 Delivery Lanes)

Exec commits every message to SQLite first, then delivers it automatically:
- **Lane A (In-band):** Returned in `orchestration_status` and signaled via the `inbox: N unread` trailer on any orchestration tool call.
- **Lane B (Live Steer):** Injected mid-turn into running managed agents (`turn/steer` on Codex/Pi, tool-boundary injection on Claude Code).
- **Lane C (Wake Turn):** Starts a new turn when an idle/waiting agent receives a `directive`, `answer`, `question`, or `result`.
- **Lane D (Terminal PTY):** Typed into an observed terminal worker when it is waiting at its input prompt.

## Live Steering and Answering Questions

| Situation | Action |
|---|---|
| A child is in `state: "asking"` | Read its question via `orchestration_status(since=cursor)`, then call `orchestration_send(to="<child>", kind="answer", re="<question_id>", text="...")`. |
| You discover a fact a running child needs | Send `kind="hint"` (does not interrupt its turn). |
| A child is pursuing the wrong approach or editing the wrong file | Send `kind="directive"` with `interrupt: true` and state the new plan clearly in `text`. An interrupted child keeps its file edits so far and pivots immediately. |
| All children need a shared constraint update | Send `to="children"`, `kind="directive"` (or `"hint"`). |

## How to Wait: `orchestration_wait` vs. Ending Your Turn

Never call `orchestration_status` in a loop to check if workers finished. You have two zero-waste ways to wait:

1. **Park with `orchestration_wait` (Warm Condvar Park):**
   ```json
   { "timeoutMs": 20000, "kinds": ["result", "question"] }
   ```
   - Parks your MCP call on a Rust `Condvar` for up to `30000` ms (default `20000` ms).
   - Consumes **0 LLM tokens and 0 CPU** while keeping your harness process warm in memory.
   - Wakes in `< 5ms` as soon as a matching child message arrives or the user sends input (`reason: "message" | "user_input" | "timeout"`).
   - Returns a lightweight summary (`[{id, from, kind}]`); call `orchestration_status(since=cursor)` to read the full message envelopes.

2. **End your turn (Long Wait):**
   - If you have no local work left and children are running a long build or benchmark suite, simply end your turn.
   - While your turn is ended, you hold no running slot, and Exec wakes you with one batched turn (2-second batch window) when children finish, fail, ask a question, or go quiet.

## Reading `orchestration_status`

Always pass the `cursor` from your previous `orchestration_status` response as `since` on the next call:
- Passing `since` acknowledges every inbox message up to that cursor so your unread count clears.
- Repeating the same `since` cursor is idempotent and replays the same delta.

## Terminal Agents (`mode: "terminal"`)

Some roles or `spec` items launch CLI agents in a PTY terminal (`command_code`, `antigravity_cli`, `droid`).
- **Tier `tools` (T1):** Has MCP tools (`exec-mcp` attached); reports and receives messages in-band just like a managed agent.
- **Tier `observed` (T2):** No MCP tools; Exec observes its terminal screen, records its final printed summary as its `result`, and types `directive` and `answer` messages (`<= 1000` chars, at most 1 per 10s) when it is waiting at its composer prompt.
- **Permission prompts (`person_only`):** If an observed terminal agent stops at a `[y/n]` OS/tool permission prompt (`promptKind: "permission"`), an agent cannot approve it (`person_only`). Tell the user so they can click Approve or Deny in the Console.
