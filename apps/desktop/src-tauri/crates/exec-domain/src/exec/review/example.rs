//! The example report the review skill ships. A test parses it, so the skill
//! can never teach a format the board rejects.

/// A complete, valid re-review: one finding fixed since the previous review,
/// one still open, and one new.
pub(crate) const EXAMPLE_REPORT: &str = "---
exec: review/v1
id: 20261003-143015-k3x9
plan: EXE-12-login-token
reviewer: Claude Code / Opus 4 / High
reviewed: 2026-10-03T14:30:15Z
summary: One high finding still open, one fixed since the previous review, one new.
---

## Summary

The token expiry is still missing. The unused import is gone. The new retry
loop has no upper bound.

## Findings

<!-- exec-review:v1 agent-managed -->
- [ ] R1 high Session token never expires
  - Location: src/auth/session.ts:42
  - Evidence: createToken sets no expiry, so a stolen token works forever.
  - Action: Give the token a 24 hour expiry and test that an old token is refused.
  - Previously: 20261002-091500-p7q2 R1
- [x] R2 low Unused import in the login form
  - Location: src/login/LoginForm.tsx:3
  - Resolution: The import was removed.
  - Previously: 20261002-091500-p7q2 R2
- [ ] R3 medium Retry loop has no upper bound
  - Location: src/auth/refresh.ts:18-30
  - Evidence: refreshToken retries until it succeeds.
  - Action: Stop after 3 attempts and surface the error.
";
