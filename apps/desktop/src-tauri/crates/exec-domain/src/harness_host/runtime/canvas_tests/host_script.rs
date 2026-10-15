//! The fake node Host script (see `fixture.rs` for the gate files it reads).

pub(super) const HOST: &str = r##"#!/usr/bin/env node
const fs = require('node:fs');
const rl = require('node:readline').createInterface({ input: process.stdin });
const send = (o) => console.log(JSON.stringify(o));
const ack = (m) => send({ t: 'response', id: m.id, ok: true, payload: { op: 'acknowledged', sessionId: m.payload.sessionId } });
const ready = (p) => ({ op: 'session.ready', reused: false, binding: { sessionId: p.sessionId, threadId: p.threadId, harnessId: p.harnessId,
  nativeSessionId: 'thread_abc', modelId: 'gpt-5-codex', worktreePath: p.worktreePath, adapterVersion: 'codex-app-server/1.0.0', bindingGeneration: 1, phase: 'ready' },
  capabilities: { authentication: 'both', modelSelection: 'new_session', commandDiscovery: 'dynamic', executableCommands: true, approvals: 'native_interactive',
    persistentSessions: true, interrupt: true, questions: true, pluginsOrExtensions: true, terminalAssistantContract: 'required', nativeReconciliation: 'full' }, models: [], commands: [] });
setInterval(() => { if (fs.existsSync('eof')) { try { fs.closeSync(1); } catch (_) {} } }, 5);
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.t === 'hello') send({ t: 'ready', v: __PROTOCOL__, hostVersion: 'fixture', packs: [] });
  else if (m.t === 'shutdown') { fs.writeFileSync('shutdown-received', ''); if (!fs.existsSync('hold-exit')) process.exit(0); }
  else if (m.t === 'request' && m.payload.op === 'session.create') {
    fs.appendFileSync('creates.jsonl', JSON.stringify({ mode: m.payload.sessionMode, hasToken: typeof m.payload.mcpToken === 'string' }) + '\n');
    const answer = () => send({ t: 'response', id: m.id, ok: true, payload: ready(m.payload) });
    if (!fs.existsSync('hold')) return answer();
    const poll = setInterval(() => { if (!fs.existsSync('hold')) { clearInterval(poll); answer(); } }, 5);
  } else if (m.t === 'request' && m.payload.op === 'session.close') {
    fs.appendFileSync('closes.jsonl', JSON.stringify(m.payload) + '\n');
    const settle = () => { if (fs.existsSync('fail-close')) send({ t: 'response', id: m.id, ok: false, error: { code: 'needs_sign_in', message: 'x', retryable: true } }); else ack(m); };
    if (!fs.existsSync('hold-close')) return settle();
    const wait = setInterval(() => { if (!fs.existsSync('hold-close')) { clearInterval(wait); settle(); } }, 5);
  } else if (m.t === 'request' && m.payload.op === 'session.send') {
    fs.appendFileSync('sends.jsonl', JSON.stringify({ sessionId: m.payload.sessionId }) + '\n');
    ack(m);
  } else if (m.t === 'request' && m.payload.op === 'session.interrupt') ack(m);
  else process.exit(2);
});
"##;
