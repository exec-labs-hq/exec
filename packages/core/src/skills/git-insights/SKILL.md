---
name: git-insights
description: Inspect git history: recent commits, authorship, what changed.
---

# git-insights

Use this skill when the user asks about project history, recent changes, or
who changed what.

1. Call `git_log` to list recent commits. Pass `count` to control how many
   (default 10).
2. Pair with `git_diff` to show what actually changed in the working tree.
3. Summarize for voice: short, concrete, no raw hashes unless asked.
