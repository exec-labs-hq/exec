# Codex voice delegation: evidence and Exec implications

Researched 2026-11-10. External observations only; the Exec proposal is in [the technical plan](../architecture/baymax-agent-authority-proposal.md). Public Codex source is evidence about that implementation, not proof of every desktop release's private behavior.

## Official product behavior

[ChatGPT Voice documentation](https://learn.chatgpt.com/docs/features/voice) describes voice in existing Codex tasks using the task's conversation and selected model. Voice supports follow-ups, steering, task coordination, and task permissions. This supports Exec keeping the coding conversation authoritative. It does **not** establish a promise that Codex delegates every factual utterance or never answers conversationally. Exec's requested stricter policy is our own product requirement.

[The GPT-Live API announcement](https://openai.com/index/introducing-gpt-live-1-in-the-api/) includes a Codex SDK example: application context goes to a thread, and its final answer returns to the live conversation. It omits connection setup and complete handoff handling; it is an architectural example, not a production implementation to copy verbatim.

## API architecture

[Voice agents](https://developers.openai.com/api/docs/guides/voice-agents) distinguishes a live voice frontend with an independent backend, a single Realtime agent, and a controlled transcription/agent/synthesis pipeline. The latter offers explicit stage control. For Exec, choose according to the required answer authority, not the newest model name.

[Delegation and tools](https://developers.openai.com/api/docs/guides/live-delegation) supports client-owned backends. `session.delegation.created` supplies identity and an offset, not the request text. Collect timestamped transcripts locally; preserve the delegation ID when returning updates. Commentary is paraphrased by the live model. Append acknowledgments confirm context delivery, not completed playback. The guide also permits application-owned transcript triggers. These distinctions rule out treating a function-call description, append acknowledgment, or generated transcript as proof that the right answer was heard.

[Prompting GPT-Live](https://developers.openai.com/api/docs/guides/live-prompting) describes explicit delegation conditions and warns that a spoken promise does not prove work began. Prompting and application-controlled playback serve different purposes. Consequently, removing Exec's direct-answer exception is useful containment, but not a hard authority guarantee.

## Public Codex implementation

Inspected upstream revision `c875667eb837663697d5ffa32d375043434e73b4`, retrieved 2026-11-10:

- [Core realtime implementation](https://github.com/openai/codex/blob/c875667eb837663697d5ffa32d375043434e73b4/codex-rs/core/src/realtime_conversation.rs): `RealtimeHandoffAdmission` serializes routing and retirement. `handoff_out`, streaming handoff methods, and transcript-tail handling distinguish backend output from realtime conversation state. These are useful ownership patterns, not an API contract for Exec.
- [App-server integration tests](https://github.com/openai/codex/blob/c875667eb837663697d5ffa32d375043434e73b4/codex-rs/app-server/tests/suite/v2/realtime_conversation.rs): tests cover client-managed output, delegated context/manual appends, steering an active background turn, output routing, resumed threads, and end-of-session tails. We inspected tests; we did not run the upstream suite.
- [Reported missed-instruction issue](https://github.com/openai/codex/issues/59635): a reporter describes transcript text failing to reach an active task. This is an unverified user report, useful as a regression scenario, not proof about our runtime or a universal Codex defect.

## X and Hacker News

The user explicitly requested community research. Community reports inform UX scenarios; technical decisions above rely on primary documentation and source.

- [OpenAI Developers launch post on X](https://x.com/OpenAIDevs/status/2098099372999446590): discovered through indexed references; direct fetch returned HTTP 403. Its full content was not independently verified and is not used as technical evidence. The official announcement above supplies the supported architecture.
- [GPT-Live launch discussion](https://news.ycombinator.com/item?id=48834405): inspected the discussion; conversational style preferences vary. Treat them as qualitative feedback, not performance measurements.
- [API launch discussion](https://news.ycombinator.com/item?id=49646963): one commenter values adding voice in front of an existing harness. This agrees with the user's desired UX but supplies no runtime guarantee.
- [Ask HN experiences](https://news.ycombinator.com/item?id=48995524): commenters discuss excessive interjections, repetition, and varying perceived competence. Use these to test quiet listening and grounded answers, not to infer model internals or reliability rates.

## Limits of this research

No claim is made about private Codex desktop prompts, exact internal provider routing, or guaranteed word-for-word narration. No benchmark or launch statistic is transferred to Exec. Current model names and capability availability must come from runtime discovery and deployment configuration. The user's Claude example was not replayed in this research turn; Exec's direct-answer permission was verified in source, while attribution of that specific audible answer requires its trace.
