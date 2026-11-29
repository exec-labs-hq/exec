import type { PlaywrightTauriHost } from './tauri-host.js';

/**
 * The spoken conversation, the call pill, lessons and voice settings. The fake shell takes each
 * command and answers as an idle, signed-in shell would: nothing is spoken,
 * and the saved choices are the defaults. Specs that need more override the command they care about.
 */
export function registerSpokenConversationHandlers(host: PlaywrightTauriHost): void {
  for (const command of ['voice_delegation_update', 'voice_narrate', 'voice_stop_speaking', 'voice_tool_result']) {
    host.registerHandler(command, async () => 'accepted');
  }
  for (const command of ['screen_grant_begin', 'screen_grant_end',
    'companion_drag', 'voice_realtime_record', 'voice_project_agent_clear', 'usage_outbox_settle', 'dictation_action']) {
    host.registerHandler(command, async () => undefined);
  }
  let companionState: unknown = null;
  let companionLauncher = false;
  host.registerHandler('companion_sync', async (args) => {
    if (host.state.voiceKeysPause.paused) {
      companionState = null;
      companionLauncher = false;
      await host.emitTo('companion', 'companion://state', null);
      return undefined;
    }
    companionState = args.state ?? null;
    companionLauncher = Boolean(args.launcher);
    await host.emitTo('companion', 'companion://state', companionState);
    return undefined;
  });
  host.registerHandler('companion_state', async () => companionState);
  host.registerHandler('companion_action', async (args) => {
    if (args.action === 'start_voice') {
      if (host.state.voiceKeysPause.paused) throw new Error('Voice is not available yet.');
      if (!companionLauncher || companionState !== null) throw new Error('Voice is already active or unavailable.');
    }
    await host.emitTo('console', 'companion://action', args.action);
    return undefined;
  });
  host.registerHandler('companion_choose', async (args) => {
    await host.emitTo('console', 'companion://choose', { kind: args.kind, id: args.id });
    return undefined;
  });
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
