import type { PlaywrightTauriHost } from './tauri-host.js';
import { registerVoiceHistoryHandlers } from './voice-history-handlers.js';

/**
 * The spoken conversation, the call pill, lessons and voice settings. The fake shell takes each
 * command and answers as an idle, signed-in shell would: nothing is spoken,
 * and the saved choices are the defaults. Specs that need more override the command they care about.
 */
export function registerSpokenConversationHandlers(host: PlaywrightTauriHost): void {
  registerVoiceHistoryHandlers(host);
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
  const TALK_KEYS: Readonly<Record<string, true>> = { left_option: true, right_option: true };
  const DICTATE_KEYS: Readonly<Record<string, true>> = { left_control: true, right_control: true };
  const SCREEN_TOOLS: Readonly<Record<string, true>> = { pencil: true, area: true };
  const validLanguage = (tag: string): boolean => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(tag);
  const isPracticeJpeg = (image: unknown): image is string => {
    if (typeof image !== 'string' || image.length === 0 || image.length > 64_000 || image.length % 4 !== 0) return false;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image)) return false;
    const bytes = Buffer.from(image, 'base64');
    if (bytes.toString('base64') !== image || bytes.length < 4) return false;
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
  };
  const invalidArguments = (message: string): Error =>
    Object.assign(new Error(message), { code: 'invalid_arguments', retryable: false });
  const consoleOnly = (label: string): void => {
    if (label !== 'console') throw Object.assign(new Error('Not allowed'), { code: 'forbidden', retryable: false });
  };

  let preferences = {
    enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null as string | null, spokenReplies: true,
    wakeWord: false, dictation: true, dictateKey: 'left_control', dictationLanguage: null as string | null, dictationSounds: true,
  };
  const voiceActive = true;
  const view = () => ({ preferences: { ...preferences }, active: voiceActive, voices, wakeStatus: 'off' as const });
  host.registerHandler('voice_settings_get', async (_args, label) => {
    consoleOnly(label);
    return view();
  });

  const onboardingState = { holding: false, locked: false, bound: false, screenShared: false };
  const completedOnboardingAccounts = new Set<string>(
    host.state.onboardingCompleted ? [host.state.fapi.userId, 'user_osslocal'] : [],
  );
  let dictationHolding = false;
  let onboardingTakeSeq = 0;
  let onboardingTurnSpoken = false;
  const ONBOARDING_SESSION = 'onboarding-voice';

  host.registerHandler('onboarding_state_get', async (args, label) => {
    consoleOnly(label);
    const accountId = typeof args.account_id === 'string' ? args.account_id.trim() : '';
    if (!accountId) throw invalidArguments('Invalid account identifier.');
    return { completed: completedOnboardingAccounts.has(accountId) };
  });

  host.registerHandler('onboarding_state_mark_done', async (args, label) => {
    consoleOnly(label);
    const accountId = typeof args.account_id === 'string' ? args.account_id.trim() : '';
    if (!accountId) throw invalidArguments('Invalid account identifier.');
    completedOnboardingAccounts.add(accountId);
    return { completed: true };
  });

  host.registerHandler('voice_keys_pause', async (args, label) => {
    consoleOnly(label);
    const paused = Boolean(args.paused);
    host.state.voiceKeysPause = {
      paused,
      lease: typeof args.lease === 'number' ? args.lease : null,
    };
    if (!paused) {
      onboardingState.holding = false;
      onboardingState.locked = false;
      onboardingState.bound = false;
      onboardingState.screenShared = false;
      onboardingTurnSpoken = false;
      dictationHolding = false;
    }
  });

  host.registerHandler('onboarding_dictation_gesture', async (args, label) => {
    consoleOnly(label);
    if (!host.state.fapi.signedIn) return { accepted: false, reason: 'signed_out' };
    if (!host.state.voiceKeysPause.paused) return { accepted: false, reason: 'not_onboarding' };
    const gesture = String(args.gesture ?? '');
    if (gesture === 'down') {
      if (!preferences.enabled || !preferences.dictation) return { accepted: false, reason: 'disabled' };
      dictationHolding = true;
      await host.emit('dictation:pill', { pill: 'listening' });
      return { accepted: true };
    }
    if (gesture === 'up') {
      if (!dictationHolding) return { accepted: true };
      dictationHolding = false;
      const takeId = `onb-take-${++onboardingTakeSeq}`;
      await host.emit('dictation:pill', { pill: 'transcribing' });
      await host.emit('dictation:onboarding', { takeId, text: 'Hey, hello' });
      await host.emit('dictation:pill', { pill: 'inserted' });
      return { accepted: true };
    }
    if (gesture === 'abort' || gesture === 'cancel' || gesture === 'leave') {
      dictationHolding = false;
      await host.emit('dictation:pill', { pill: null });
      return { accepted: true };
    }
    throw invalidArguments('Invalid onboarding dictation gesture.');
  });

  host.registerHandler('onboarding_voice_gesture', async (args, label) => {
    consoleOnly(label);
    if (!host.state.fapi.signedIn) return { accepted: false, reason: 'signed_out' };
    if (!host.state.voiceKeysPause.paused) return { accepted: false, reason: 'not_onboarding' };
    const gesture = String(args.gesture ?? '');
    if (gesture === 'ptt_down' || gesture === 'handsfree_lock') {
      if (!preferences.enabled) return { accepted: false, reason: 'disabled' };
      const handsFree = gesture === 'handsfree_lock';
      if (onboardingState.locked || (!handsFree && onboardingState.holding)) return { accepted: true };
      onboardingState.bound = true;
      onboardingState.holding = !handsFree;
      onboardingState.locked = handsFree;
      onboardingState.screenShared = false;
      await host.emit('state:changed', {
        state: handsFree ? 'handsfree_locked' : 'ptt_capture',
        mode: handsFree ? 'hands_free' : 'push_to_talk',
        session_id: ONBOARDING_SESSION,
      });
      if (!handsFree && !onboardingTurnSpoken) {
        onboardingTurnSpoken = true;
        await host.emit('voice:caption', { sessionId: ONBOARDING_SESSION, role: 'user', delta: 'Hey, hello' });
      }
      return { accepted: true };
    }
    if (gesture === 'screen_context') {
      const activeBound = onboardingState.bound && (onboardingState.holding || onboardingState.locked) && onboardingState.locked;
      if (!activeBound || !isPracticeJpeg(args.screen_image)) {
        return { accepted: false, reason: 'unavailable' };
      }
      onboardingState.screenShared = true;
      return { accepted: true, screenContextShared: true };
    }
    if (gesture === 'ptt_up') {
      const hasImage = args.screen_image !== undefined && args.screen_image !== null;
      const wasHolding = onboardingState.holding;
      onboardingState.holding = false;
      onboardingTurnSpoken = false;
      if (!wasHolding || onboardingState.locked) return { accepted: true };
      if (hasImage && (!onboardingState.bound || !isPracticeJpeg(args.screen_image))) {
        await host.emit('state:changed', { state: 'on_call', mode: null, session_id: ONBOARDING_SESSION });
        return { accepted: false, reason: 'unavailable' };
      }
      if (hasImage) onboardingState.screenShared = true;
      await host.emit('state:changed', { state: 'speaking', mode: null, session_id: ONBOARDING_SESSION });
      await host.emit('voice:caption', {
        sessionId: ONBOARDING_SESSION,
        role: 'assistant',
        delta: hasImage ? 'Layout shift measures how much the page moves.' : 'Hey there, nice to meet you.',
      });
      await host.emit('state:changed', { state: 'on_call', mode: null, session_id: ONBOARDING_SESSION });
      return hasImage ? { accepted: true, screenContextShared: true } : { accepted: true };
    }
    if (gesture === 'end' || gesture === 'leave') {
      onboardingState.holding = false;
      onboardingState.locked = false;
      onboardingState.screenShared = false;
      if (gesture === 'leave') onboardingState.bound = false;
      onboardingTurnSpoken = false;
      await host.emit('state:changed', { state: 'idle', mode: null, session_id: null });
      return { accepted: true };
    }
    throw invalidArguments('Invalid onboarding voice gesture.');
  });

  host.registerHandler('voice_preview', async () => ({ mime: 'audio/mpeg', audio: '' }));
  host.registerHandler('voice_settings_set', async (args, label) => {
    consoleOnly(label);
    const raw = args.preferences;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalidArguments('Invalid voice preferences.');
    const next = { ...preferences, ...(raw as Record<string, unknown>) };
    if (typeof next.enabled !== 'boolean' || typeof next.spokenReplies !== 'boolean'
      || typeof next.wakeWord !== 'boolean' || typeof next.dictation !== 'boolean'
      || typeof next.dictationSounds !== 'boolean') {
      throw invalidArguments('Invalid voice preference flags.');
    }
    if (!TALK_KEYS[String(next.talkKeys)] || !DICTATE_KEYS[String(next.dictateKey)]
      || String(next.talkKeys) === String(next.dictateKey)) {
      throw invalidArguments('Talk keys and dictation key must use distinct valid modifiers.');
    }
    if (!SCREEN_TOOLS[String(next.screenTool)]) {
      throw invalidArguments('That screen tool is not available.');
    }
    if (next.voice !== null && (typeof next.voice !== 'string' || !voices.includes(next.voice))) {
      throw invalidArguments('That voice is not available.');
    }
    if (next.dictationLanguage !== null
      && (typeof next.dictationLanguage !== 'string' || !validLanguage(next.dictationLanguage))) {
      throw invalidArguments('That dictation language is not available.');
    }
    preferences = next as typeof preferences;
    return view();
  });
}
