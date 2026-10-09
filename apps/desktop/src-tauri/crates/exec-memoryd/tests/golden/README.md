# Memory classifier golden set

`judge_pairs.json` contains exactly 30 hand-authored comparison pairs:

- 8 active paraphrases expected to resolve as `same`.
- 6 active contradictions expected to resolve as `replaces`.
- 8 unrelated pairs expected to select `none`.
- 8 paraphrases of archived memories expected to select the archived memory.

It is evaluated only by an explicit live command. It is not a Rust integration
test and no CI target invokes the binary:

```bash
EXEC_API_BASE_URL='https://api.example.com' \
  cargo run -p exec-daemon --bin exec-memory-golden -- --live
```

Set `EXEC_MEMORY_GOLDEN_BEARER` to a short-lived value in the environment before
running. Do not put its literal value in a shell command, shell history, or chat.
The evaluator reads it only from the current process environment and never
includes it in output. The command prints JSON containing
precision and recall for the active-match, archived-match, `same`, and
`replaces` thresholds. The report also records the resolved model, run time,
and each pair's expected outcome, accepted decision, target probability,
match margin, and relation probability. It does not repeat the comparison
text. A failed gateway call makes the command exit nonzero so a partial report
is not mistaken for an evaluation.

By default, `--live` is a quality gate. Its `quality` result uses the
`exact_fixture_v1` policy: all 30 pairs must complete, no gateway call may
fail, each metric must cover its fixture positives (14 active matches, 8
archived matches, 8 `same`, and 6 `replaces`), and each must have zero false
positives and zero false negatives. A completed run with poor precision or
recall therefore exits nonzero and includes `quality.passed=false` plus stable
failure categories in its JSON report.

Use `--live --report-only` only for manual threshold investigation. It still
prints the same explicit quality result, but exits nonzero only for an
incomplete or failed gateway run. A report-only exit code is not a quality pass.

## Score retention analysis

- The production `judgments` cache stores the classifier answer, including
  probabilities, but not the request text. Cache keys include the rubric hash
  and resolved model. Startup pruning removes up to 1,000 entries older than
  30 days, so the cache is not a durable evaluation dataset or a strict
  30-day deletion guarantee.
- A completed curation candidate retains only its L1 triage scalar scores in
  `scores_json`, linked to the review outcome. The checkpoint's full answer
  and story pack are cleared when L5 commits. No comparison text is added to
  the candidate score snapshot.
- The synthetic golden fixture and its per-pair report are the reproducible
  source for match and relation threshold tuning. Production cache rows must
  not be treated as labeled ground truth, and their lifetime must not be
  extended solely to tune thresholds.

## Tuning notes

Do not edit a threshold from a single run. Save the JSON report outside the
repository, inspect false positives and false negatives, then make a small
change to one threshold and rerun the same fixture with the same resolved
model. Keep the model identifier, timestamp, report, and rationale together.

Prioritize precision for archived matches and `replaces`: blocking an archived
memory or changing a current memory is more costly than presenting a review
choice. If active-match recall is low while precision is high, first inspect
the suspect-selection set and the match-margin rule before lowering the match
floor. If a relation label has low precision, increase `RELATION_MIN` before
changing the match thresholds. Every tuning change needs a new report and a
focused regression that explains the changed boundary.

## Offline note-search baseline

- `note_search_baseline.json` records 50 queries over ten synthetic developer notes.
- The stored `base_commit` identifies the actual pre-cutover SQL implementation used to capture top results.
- Inputs cover ordinary title/body terms, label filters, archived status and empty misses.
- `regression_note_search_baseline` repeats the same queries against notes and verifies the first title or empty result, plus usable selected read references.
- This is local lexical-search compatibility evidence; it does not evaluate the live classifier or tune its thresholds.
