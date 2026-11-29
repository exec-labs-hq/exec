import { randomUUID } from 'node:crypto';
import { registerArtifactProjectHandlers } from './artifact-project-handlers.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

const SNAPSHOT_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export function registerArtifactBrowserTerminalAndVoiceHandlers(host: PlaywrightTauriHost): void {
  registerArtifactProjectHandlers(host);
  host.registerHandler('artifact_project_reveal', async () => null);
  host.registerHandler('artifact_project_copy_path', async (args) => `/workspace/artifacts/${String(args.slug ?? 'architecture-overview')}`);
  host.registerHandler('artifact_page_open', async (args) => `artifact-page-${String(args.token ?? '1')}`);
  for (const cmd of ['artifact_page_load', 'artifact_page_reload', 'artifact_page_set_bounds', 'artifact_page_set_frozen', 'artifact_page_print', 'artifact_page_release', 'artifact_pages_set_theme']) {
    host.registerHandler(cmd, async () => null);
  }
  host.registerHandler('artifact_page_snapshot', async () => SNAPSHOT_DATA_URL);
  let activeProfileId = 'prof-default';
  const profiles: Array<{ id: string; name: string; email: string | null; picture: string | null; chromeFolder: string | null; createdMs: number; syncedMs: number | null }> = [
    { id: 'prof-default', name: 'Default', email: 'ada@exec.test', picture: null, chromeFolder: 'Default', createdMs: host.state.nowMs - 86_400_000, syncedMs: host.state.nowMs },
    { id: 'prof-staging', name: 'Staging QA', email: 'qa@exec.test', picture: null, chromeFolder: null, createdMs: host.state.nowMs - 3600_000, syncedMs: null },
  ];
  let historyRows = [
    { url: 'https://docs.exec.test/getting-started', title: 'Exec Documentation', visitCount: 4, lastVisitMs: host.state.nowMs - 60_000 },
    { url: 'https://github.com/exec/exec-monorepo', title: 'exec/exec-monorepo', visitCount: 9, lastVisitMs: host.state.nowMs - 10_000 },
  ];
  let passwordRows = [{ id: 'pwd-1', origin: 'https://staging.exec.test', username: 'ada@exec.test', lastUsedMs: host.state.nowMs - 3600_000 }];
  host.registerHandler('browser_agent_capacity', async () => ({ active: 0, limit: 4 }));
  host.registerHandler('browser_agent_tabs', async () => []);
  host.registerHandler('browser_task_create', (args) => {
    const task = host.state.tasks.find((candidate) => candidate.scopeId === args.threadId);
    if (!task || task.archivedAt != null) throw new Error('That page is not available.');
    const uuid = randomUUID();
    const resourceId = `browser:${uuid}`;
    return { threadId: task.scopeId, resourceId, tab: {
      id: resourceId, kind: 'browser', title: 'New tab', webviewLabel: `browser-${uuid}`, url: '', agentOwned: false,
    } };
  });
  host.registerHandler('browser_task_list', async (args) => ({ threadId: String(args.threadId ?? ''), taskId: String(args.threadId ?? ''), resources: [] }));
  host.registerHandler('browser_task_open', async (args) => ({
    type: 'unavailable', resourceId: String(args.resourceId ?? ''), message: 'That page is not available.', reopenUrl: null,
  }));
  host.registerHandler('personal_browser_pages', async (args) => ({
    userId: 'user-ada', threadId: String(args.thread_id ?? ''), taskId: String(args.thread_id ?? ''), writable: true, pages: [],
  }));
  host.registerHandler('browser_mcp_status', async () => ({ available: true, terminalCursorAvailable: true }));
  host.registerHandler('browser_create', async (args) => {
    const label = String(args.label ?? 'browser-1'), url = String(args.url ?? 'https://docs.exec.test');
    setTimeout(() => { void host.emit(`browser://${label}/state`, { url, title: 'Exec Docs', loading: false, canGoBack: false, canGoForward: false }); }, 10);
  });
  host.registerHandler('browser_navigate', async (args) => {
    const label = String(args.label ?? 'browser-1'), url = String(args.url ?? 'https://docs.exec.test');
    historyRows.unshift({ url, title: url, visitCount: 1, lastVisitMs: Date.now() });
    await host.emit(`browser://${label}/state`, { url, title: `Page: ${url}`, loading: false, canGoBack: true, canGoForward: false });
  });
  for (const cmd of ['browser_back', 'browser_forward', 'browser_reload', 'browser_set_bounds', 'browser_set_visible', 'browser_set_frozen', 'browser_close', 'browser_release', 'browser_open_devtools', 'browser_password_fill']) {
    host.registerHandler(cmd, async () => undefined);
  }
  host.registerHandler('browser_snapshot', async () => SNAPSHOT_DATA_URL);
  host.registerHandler('browser_eval', async () => 'ok');
  host.registerHandler('browser_detach', async (args) => { await host.emit('browser://detached', { label: String(args.label ?? 'browser-1') }); });
  host.registerHandler('browser_reattach', async (args) => { await host.emit('browser://reattach', { label: String(args.label ?? 'browser-1') }); });
  host.registerHandler('browser_clear_data', async () => { historyRows = []; });
  host.registerHandler('browser_history_list', async (args) => {
    const q = String(args.query ?? '').toLowerCase();
    return historyRows.filter((r) => !q || r.url.toLowerCase().includes(q) || r.title.toLowerCase().includes(q));
  });
  host.registerHandler('browser_history_suggest', async (args) => {
    const q = String(args.text ?? '').toLowerCase();
    return historyRows.filter((r) => !q || r.url.toLowerCase().includes(q) || r.title.toLowerCase().includes(q));
  });
  host.registerHandler('browser_history_icons', async () => ({}));
  host.registerHandler('browser_history_delete', async (args) => { historyRows = historyRows.filter((r) => r.url !== args.url); });
  host.registerHandler('browser_history_clear', async () => { historyRows = []; });
  host.registerHandler('browser_passwords_list', async () => passwordRows);
  host.registerHandler('browser_passwords_for_tab', async () => passwordRows);
  host.registerHandler('browser_password_answer', async (args) => {
    if (args.save) passwordRows.unshift({ id: `pwd-${passwordRows.length + 1}`, origin: 'https://app.exec.test', username: 'ada@exec.test', lastUsedMs: Date.now() });
  });
  host.registerHandler('browser_password_delete', async (args) => { passwordRows = passwordRows.filter((p) => p.id !== args.id); });
  host.registerHandler('browser_import_sources', async () => [{
    id: 'chrome', name: 'Google Chrome', available: true, reason: null,
    profiles: [{ id: 'chrome-default', name: 'Person 1', email: 'ada@exec.test', picture: null, path: '/mock/Chrome/Default', cookieCount: 42 }],
  }]);
  host.registerHandler('browser_import', async () => ({ cookiesImported: 42, passwordsImported: 3, historyImported: 120 }));
  host.registerHandler('browser_profiles', async () => ({ activeId: activeProfileId, profiles, canAdd: true }));
  host.registerHandler('browser_profile_switch', async (args) => { activeProfileId = String(args.id ?? activeProfileId); await host.emit('browser://profiles', {}); });
  host.registerHandler('browser_profile_create', async () => {
    const id = `prof-${profiles.length + 1}`;
    profiles.push({ id, name: `Profile ${profiles.length + 1}`, email: null, picture: null, chromeFolder: null, createdMs: Date.now(), syncedMs: null });
    activeProfileId = id; await host.emit('browser://profiles', {}); return id;
  });
  host.registerHandler('browser_profile_sync', async () => ({ cookiesImported: 15, passwordsImported: 1, historyImported: 30 }));
  host.registerHandler('browser_profile_delete', async (args) => {
    const idx = profiles.findIndex((p) => p.id === args.id); if (idx >= 0) profiles.splice(idx, 1);
    await host.emit('browser://profiles', {});
  });

  host.registerHandler('computer_agent_capacity', async () => ({ active: 0, limit: 1 }));
  host.registerHandler('computer_take_over', async () => { await host.emit('computer://taken-over', { takenOver: true, targetApp: 'Calculator', controller: 'person' }); });
  host.registerHandler('computer_return_to_sandbox', async () => { await host.emit('computer://taken-over', { takenOver: false, targetApp: 'Calculator', controller: 'agent' }); });
  host.registerHandler('computer_close', async () => undefined);

  host.registerHandler('pty_create', async (args) => {
    const id = String(args.id ?? 'pty-1');
    setTimeout(() => { void host.emit(`pty-data-${id}`, Buffer.from('exec-monorepo % ', 'utf8').toString('base64')); }, 15);
  });
  host.registerHandler('pty_create_agent', async (args) => {
    const id = String(args.id ?? 'pty-agent-1');
    setTimeout(() => { void host.emit(`pty-data-${id}`, Buffer.from('Codex Terminal Agent Ready\r\n', 'utf8').toString('base64')); }, 15);
  });
  host.registerHandler('pty_create_agent_session', async (args) => {
    const id = String(args.id ?? 'pty-session-1');
    setTimeout(() => { void host.emit(`pty-data-${id}`, Buffer.from('Resumed session ext-sess-1\r\n', 'utf8').toString('base64')); }, 15);
  });
  host.registerHandler('pty_write', async (args) => {
    await host.emit(`pty-data-${String(args.id ?? 'pty-1')}`, Buffer.from(String(args.data ?? ''), 'utf8').toString('base64'));
  });
  host.registerHandler('pty_write_agent_prompt', async (args) => {
    await host.emit(`pty-data-${String(args.id ?? 'pty-1')}`, Buffer.from('Handover prompt applied.\r\n', 'utf8').toString('base64'));
  });
  host.registerHandler('pty_sync', async (args) => {
    await host.emit(`pty-sync-${String(args.id ?? 'pty-1')}`, { nonce: String(args.nonce ?? ''), offset: 0 });
    return { start: 0, end: 0, replay: '' };
  });
  for (const cmd of ['pty_resize', 'pty_close', 'pty_close_thread']) host.registerHandler(cmd, async () => undefined);

  const terminalCatalog: { revision: number; items: Array<Record<string, any>> } = {
    revision: 1,
    items: [{
      id: 'terminal:curated:codex', experience: 'terminal' as const, source: 'curated' as const,
      displayName: 'Codex CLI', description: 'OpenAI terminal coding agent.', icon: 'codex',
      order: 1, enabled: true, readiness: 'ready' as const, reason: null, version: '0.45.0',
      installationUrl: 'https://github.com/openai/codex', acceptsLaunchPrompt: true, canWriteLessons: true,
      terminal: { startsAs: 'codex', found: true, location: '/opt/homebrew/bin/codex', program: 'codex', launchArgs: [], probeArgs: ['--version'], editable: false },
    }],
  };
  host.registerHandler('terminal_agent_catalog', async () => terminalCatalog);
  host.registerHandler('terminal_agent_refresh', async () => { terminalCatalog.revision += 1; await host.emit('terminal-agents-changed', terminalCatalog.revision); });
  host.registerHandler('terminal_agent_test_draft', async () => ({ verified: true, version: '1.0.0', reason: null }));
  host.registerHandler('terminal_agent_save', async (args) => {
    const draft = (args.draft ?? {}) as Record<string, any>;
    const id = (args.agent_id as string | null) ?? `terminal:custom:${terminalCatalog.items.length + 1}`;
    terminalCatalog.items.push({
      id, experience: 'terminal', source: 'custom' as any, displayName: String(draft.label ?? 'Custom Agent'),
      description: String(draft.description ?? ''), icon: 'terminal', order: terminalCatalog.items.length + 1,
      enabled: Boolean(draft.enabled ?? true), readiness: 'ready', reason: null, version: '1.0.0',
      installationUrl: null, acceptsLaunchPrompt: false, canWriteLessons: false,
      terminal: {
        startsAs: String(draft.program ?? 'custom-cli'), found: true, location: String(draft.program ?? '/usr/local/bin/custom-cli'),
        program: String(draft.program ?? 'custom-cli'),
        launchArgs: Array.isArray(draft.launchArgs) ? draft.launchArgs.map(String) : [],
        probeArgs: Array.isArray(draft.probeArgs) ? draft.probeArgs.map(String) : ['--version'], editable: true,
      },
    });
    terminalCatalog.revision += 1;
    return id;
  });
  host.registerHandler('terminal_agent_remove', async (args) => { terminalCatalog.items = terminalCatalog.items.filter((i) => i.id !== args.agent_id); });
  host.registerHandler('terminal_agent_set_enabled', async (args) => {
    const item = terminalCatalog.items.find((i) => i.id === args.agent_id);
    if (item) item.enabled = Boolean(args.enabled);
  });
  host.registerHandler('terminal_agent_set_executable', async (args) => {
    const item = terminalCatalog.items.find((i) => i.id === args.agent_id);
    if (item && typeof args.path === 'string') item.terminal.location = args.path;
  });

  for (const voiceCmd of ['wake', 'send', 'cancel', 'lock_handsfree', 'end_session', 'bind_voice_conversation', 'unbind_voice_conversation', 'release_voice_input', 'set_voice_muted', 'retry_voice']) {
    host.registerHandler(voiceCmd, async (args) => {
      if (voiceCmd === 'wake') await host.emit('state:changed', { state: 'listening', mode: (args.mode ?? 'push_to_talk') as any, session_id: 'voice-sess-1' });
      else if (voiceCmd === 'end_session' || voiceCmd === 'cancel' || voiceCmd === 'release_voice_input') await host.emit('state:changed', { state: 'idle', mode: null, session_id: null });
      else if (voiceCmd === 'set_voice_muted') await host.emit('voice:muted', { muted: Boolean(args.muted) });
      return 'accepted';
    });
  }
  for (const navCmd of ['snooze', 'open_exec_console', 'expand_session', 'collapse_to_pill']) host.registerHandler(navCmd, async () => undefined);
  registerSpokenConversationHandlers(host);
}

/**
 * The spoken conversation, the call pill, lessons and voice settings. The fake shell takes each
 * command and answers as an idle, signed-in shell would: nothing is spoken,
 * and the saved choices are the defaults. Specs that need more override the command they care about.
 */
function registerSpokenConversationHandlers(host: PlaywrightTauriHost): void {
  for (const command of ['voice_delegation_update', 'voice_narrate', 'voice_stop_speaking', 'voice_tool_result']) {
    host.registerHandler(command, async () => 'accepted');
  }
  for (const command of ['screen_grant_begin', 'screen_grant_end',
    'companion_sync', 'companion_action', 'companion_choose', 'companion_drag', 'voice_realtime_record', 'voice_project_agent_clear', 'usage_outbox_settle', 'dictation_action']) {
    host.registerHandler(command, async () => undefined);
  }
  host.registerHandler('companion_state', async () => null);
  // No take is in progress in a browser test: nothing is shown.
  host.registerHandler('dictation_view', async () => ({ pill: null }));
  host.registerHandler('companion_menu', async () => 'below');
  host.registerHandler('companion_menu_side', async () => 'below');
  host.registerHandler('companion_corner', async () => 'bottom-right');
  host.registerHandler('companion_drag_feedback', async () => ({ revision: 0, dragging: false }));
  host.registerHandler('voice_project_agent_get', async () => null);
  host.registerHandler('voice_project_agent_set', async (args) => ({
    repositoryId: String(args.repository_id), harnessId: String(args.harness_id),
    modelId: typeof args.model_id === 'string' ? args.model_id : null, updatedAtMs: 0,
  }));
  host.registerHandler('usage_outbox_next', async () => null);
  const voices = ['Puck', 'Achird', 'Zephyr', 'Aoede', 'Kore', 'Fenrir', 'Leda', 'Charon', 'Sulafat', 'Vindemiatrix'];
  let preferences = {
    enabled: true, talkKeys: 'left_option', voice: null as string | null, spokenReplies: true,
    wakeWord: false, dictation: true, dictateKey: 'left_control', dictationLanguage: null as string | null, dictationSounds: true,
  };
  const view = () => ({ preferences, active: preferences.enabled, voices, wakeStatus: 'off' as const });
  host.registerHandler('voice_settings_get', async () => view());
  host.registerHandler('voice_keys_pause', async (args) => {
    host.state.voiceKeysPause = {
      paused: Boolean(args.paused),
      lease: typeof args.lease === 'number' ? args.lease : null,
    };
  });
  let onboardingTakeSeq = 0;
  host.registerHandler('onboarding_dictation_gesture', async (args) => {
    const gesture = String(args.gesture ?? '');
    if (gesture === 'down') {
      await host.emit('dictation:pill', { pill: 'listening' });
      return { accepted: true };
    }
    if (gesture === 'up') {
      const takeId = `onb-take-${++onboardingTakeSeq}`;
      await host.emit('dictation:pill', { pill: 'transcribing' });
      await host.emit('dictation:onboarding', { takeId, text: 'Hey, hello' });
      await host.emit('dictation:pill', { pill: 'inserted' });
      return { accepted: true };
    }
    await host.emit('dictation:pill', { pill: null });
    return { accepted: true };
  });
  let onboardingTurnSpoken = false;
  host.registerHandler('onboarding_voice_gesture', async (args) => {
    const gesture = String(args.gesture ?? '');
    if (gesture === 'ptt_down' || gesture === 'handsfree_lock') {
      const handsFree = gesture === 'handsfree_lock';
      await host.emit('state:changed', {
        state: handsFree ? 'handsfree_locked' : 'ptt_capture',
        mode: handsFree ? 'hands_free' : 'push_to_talk',
        session_id: 'onb-voice-1',
      });
      if (!onboardingTurnSpoken) {
        onboardingTurnSpoken = true;
        await host.emit('voice:caption', { sessionId: 'onb-voice-1', role: 'user', delta: 'Hey, hello' });
      }
      if (handsFree) {
        await host.emit('state:changed', { state: 'speaking', mode: 'hands_free', session_id: 'onb-voice-1' });
        await host.emit('voice:caption', { sessionId: 'onb-voice-1', role: 'assistant', delta: 'Hey! Hands-free is working.' });
        await host.emit('state:changed', { state: 'handsfree_locked', mode: 'hands_free', session_id: 'onb-voice-1' });
        onboardingTurnSpoken = false;
      }
      return { accepted: true };
    }
    if (gesture === 'ptt_up') {
      onboardingTurnSpoken = false;
      await host.emit('state:changed', { state: 'speaking', mode: 'push_to_talk', session_id: 'onb-voice-1' });
      await host.emit('voice:caption', { sessionId: 'onb-voice-1', role: 'assistant', delta: 'Hey there, nice to meet you.' });
      await host.emit('state:changed', { state: 'on_call', mode: 'push_to_talk', session_id: 'onb-voice-1' });
      return { accepted: true };
    }
    onboardingTurnSpoken = false;
    await host.emit('state:changed', { state: 'idle', mode: null, session_id: null });
    return { accepted: true };
  });
  host.registerHandler('voice_preview', async () => ({ mime: 'audio/mpeg', audio: '' }));
  host.registerHandler('voice_settings_set', async (args) => {
    preferences = { ...preferences, ...(args.preferences as typeof preferences) };
    return view();
  });
}
