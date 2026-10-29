# Swarm Archiver: Presenting RSI Summaries in an MCP Artifact

Exec intentionally has **no separate RSI dashboard screen**. The Console stays calm: 1 row per parent worktree in the left sidebar and `[wt]` badges inside the session popover while an RSI cohort runs.
Once an RSI Swarm round finishes and all temporary worktrees are pruned to `0 bytes`, the person wants a clear, scannable record of **what hypotheses were raced, what metrics each achieved, which winner was promoted, and what we learned**.

You present this using Exec's existing MCP `artifact_*` tools (`artifact_open`, `artifact_write`, `artifact_patch`, `artifact_inspect`).

## When to create an RSI Artifact

- **Create or update an Artifact** whenever you run an RSI Swarm (`isolation: "worktree"`) that compares quantitative metrics, benchmark tables, or competing architectural/UI candidates.
- **Skip the Artifact** for a simple 1-agent check or a routine Normal Swarm where 3 lines of chat prose explain the change completely.
- **One Artifact per conversation:** If your task runs multiple RSI rounds (Round 1 -> Round 2), update the **same** `artifactId` by adding the new round section at the top and updating the progression chart/table rather than creating separate Artifacts.

## Step-by-step workflow

1. **Open a draft Artifact (once per chat):**
   ```json
   // Tool: artifact_open
   {
     "create": {
       "title": "RSI Benchmark Report: Audio Ring Buffer Latency"
     }
   }
   ```
   Save the returned `artifactId`.

2. **Write a self-contained `index.html`:**
   Call `artifact_write` with `artifactId`, `summary` (e.g., `"Round 1 results: promoted SIMD batch copy (p99 420ns -> 118ns)"`), and a single self-contained `index.html` file.
   - Follow `exec-artifacts-guide`: **zero external network/CDN requests**, inline CSS and SVG/HTML bars, and style from `<html data-exec-theme="dark|light">` using CSS variables.

3. **Verify the render with `artifact_inspect`:**
   ```json
   // Tool: artifact_inspect
   {
     "artifactId": "<artifactId>",
     "action": "read"
   }
   ```
   Confirm `errors` is empty (`[]`) and the rendered text matches your metrics. Fix any issue with `artifact_patch` before finishing.

4. **Keep your chat message concise:**
   In chat, state the winning hypothesis, the headline metric improvement (e.g., `420ns -> 118ns (-71.9%)`), and mention that the full candidate breakdown is open in the Artifact beside the chat (which the person can Save if they wish). Never dump the raw HTML into chat.

## Required sections in an RSI Report Artifact

Every RSI Report Artifact should answer four questions in 10 seconds:

1. **Headline Banner:** Baseline metric vs. Promoted Winner metric, net delta (`-71.9%`), and which worker path was promoted (`promoted: /root/idea_simd_batch`).
2. **Candidate Comparison Table (per Round):**
   - **Candidate & Path:** e.g., `/root/idea_simd_batch`
   - **Hypothesis & Prior (`p`):** e.g., `[p=0.35] Power-of-two mask + contiguous slice batch copy`
   - **Harness:** e.g., `claude_code`, `codex`, `pi`
   - **Key Metrics:** e.g., `p50: 44ns`, `p99: 118ns`, `allocs: 0`
   - **Verification:** e.g., `14/14 tests passed`
   - **Outcome Badge:** `[WINNER - Applied]`, `[PRUNED - Runner-up]`, or `[FAILED - Regressed]`
3. **Inline Visual Bar Comparison:** Simple CSS horizontal bars or inline SVG comparing each candidate against the baseline.
4. **Why the Winner Won & What Failed:** 2-3 bullet takeaways recording why the winning approach succeeded and why pruned branches fell short (so neither you nor the user repeats dead ends).

## Reference HTML Template for `artifact_write`

Use this clean, theme-aware structure when calling `artifact_write`:

```html
<!doctype html>
<html lang="en" data-exec-theme="dark">
<head>
  <meta charset="utf-8" />
  <title>RSI Report</title>
  <style>
    :root {
      --bg: #0f1115; --panel: #161920; --border: #262b36;
      --text: #eceff4; --muted: #9aa3b2; --accent: #3b82f6;
      --win-bg: #0d2818; --win-text: #4ade80; --prune-bg: #1f2430;
      --fail-bg: #2d1215; --fail-text: #f87171;
    }
    html[data-exec-theme="light"] {
      --bg: #f8fafc; --panel: #ffffff; --border: #e2e8f0;
      --text: #0f172a; --muted: #64748b; --accent: #2563eb;
      --win-bg: #dcfce7; --win-text: #15803d; --prune-bg: #f1f5f9;
      --fail-bg: #fee2e2; --fail-text: #b91c1c;
    }
    body {
      margin: 0; padding: 24px; background: var(--bg); color: var(--text);
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Inter", sans-serif;
    }
    .card {
      background: var(--panel); border: 1px solid var(--border);
      border-radius: 8px; padding: 16px; margin-bottom: 16px;
    }
    h1 { font-size: 16px; margin: 0 0 4px; }
    h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin: 0 0 12px; }
    .meta { color: var(--muted); font-size: 12px; margin-bottom: 16px; }
    .kpi-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
    .kpi-val { font-size: 20px; font-weight: 600; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
    th { color: var(--muted); font-weight: 500; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; }
    .win { background: var(--win-bg); color: var(--win-text); }
    .pruned { background: var(--prune-bg); color: var(--muted); }
    .failed { background: var(--fail-bg); color: var(--fail-text); }
    .bar-wrap { background: var(--prune-bg); border-radius: 4px; height: 8px; width: 120px; overflow: hidden; margin-top: 4px; }
    .bar { background: var(--accent); height: 100%; }
  </style>
</head>
<body>
  <h1>RSI Benchmark Report: Audio Ring Buffer Latency</h1>
  <div class="meta">Round 1 - 3 isolated worktrees raced - Temporary worktrees pruned (0 B remaining)</div>

  <div class="card kpi-row">
    <div><div class="meta">Baseline p99</div><div class="kpi-val">420 ns</div></div>
    <div><div class="meta">Winner p99 (/root/idea_simd_batch)</div><div class="kpi-val">118 ns</div></div>
    <div><div class="meta">Improvement</div><div class="kpi-val" style="color: var(--win-text)">-71.9%</div></div>
  </div>

  <div class="card">
    <h2>Round 1 Candidates</h2>
    <table>
      <thead>
        <tr><th>Candidate</th><th>Hypothesis (Prior)</th><th>Harness</th><th>p50 / p99</th><th>Outcome</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><code>/root/idea_simd_batch</code></td>
          <td>[p=0.35] Power-of-two mask + contiguous slice batch copy</td>
          <td><code>claude_code</code></td>
          <td>44 ns / 118 ns<div class="bar-wrap"><div class="bar" style="width: 28%"></div></div></td>
          <td><span class="badge win">WINNER - Applied</span></td>
        </tr>
        <tr>
          <td><code>/root/idea_lockfree_spsc</code></td>
          <td>[p=0.40] Cache-padded SPSC atomic ring</td>
          <td><code>codex</code></td>
          <td>51 ns / 142 ns<div class="bar-wrap"><div class="bar" style="width: 34%"></div></div></td>
          <td><span class="badge pruned">PRUNED</span></td>
        </tr>
        <tr>
          <td><code>/root/idea_uninit_slab</code></td>
          <td>[p=0.25] Pre-zeroed slab with caller slice</td>
          <td><code>pi</code></td>
          <td>60 ns / 195 ns<div class="bar-wrap"><div class="bar" style="width: 46%"></div></div></td>
          <td><span class="badge pruned">PRUNED</span></td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="card">
    <h2>Key Takeaways</h2>
    <ul>
      <li>Bitwise power-of-two masking plus two contiguous <code>copy_from_slice</code> calls unlocked LLVM NEON auto-vectorization and cut p99 latency by 71.9%.</li>
      <li>Lock-free SPSC also beat baseline (142 ns) but cross-core atomic fence overhead on small frame counts trailed the contiguous slice batch approach.</li>
    </ul>
  </div>
</body>
</html>
```
