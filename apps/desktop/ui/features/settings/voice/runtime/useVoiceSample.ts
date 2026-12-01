import { useCallback, useEffect, useRef, useState } from 'react';

import { voicePreview } from '../../../../platform/tauri/voice-settings.js';

type SampleState = {
  voice: string | null;
  phase: 'idle' | 'loading' | 'playing' | 'failed';
  reason?: 'not_configured' | 'generic';
};

export const MAX_CACHED_VOICE_SAMPLES = 4;
export const VOICE_SAMPLE_CONTEXT_IDLE_MS = 30_000;

const IDLE: SampleState = { voice: null, phase: 'idle' };
const decoded = new Map<string, AudioBuffer>();
let activeVoiceSampleMounts = 0;
let sampleCacheEpoch = 0;

export function resetVoiceSampleCacheForTests(): void {
  sampleCacheEpoch += 1;
  decoded.clear();
}

export function cachedVoiceSampleKeysForTests(): string[] {
  return [...decoded.keys()];
}

function rememberDecodedSample(voice: string, buffer: AudioBuffer): void {
  decoded.delete(voice);
  decoded.set(voice, buffer);
  while (decoded.size > MAX_CACHED_VOICE_SAMPLES) {
    const oldest = decoded.keys().next().value;
    if (oldest === undefined) break;
    decoded.delete(oldest);
  }
}

function touchDecodedSample(voice: string): AudioBuffer | undefined {
  const existing = decoded.get(voice);
  if (!existing) return undefined;
  decoded.delete(voice);
  decoded.set(voice, existing);
  return existing;
}

function bytesOf(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Plays a short spoken sample of a voice, one at a time. Starting another sample, or leaving the
 * page, stops the one playing. Up to four recently heard samples stay decoded in an LRU cache
 * while Voice Settings remains mounted, and both the cache and AudioContext retire on unmount.
 */
export function useVoiceSample(): {
  state: SampleState;
  play: (voice: string) => void;
  stop: () => void;
} {
  const [state, setState] = useState<SampleState>(IDLE);
  const context = useRef<AudioContext | null>(null);
  const source = useRef<AudioBufferSourceNode | null>(null);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const turn = useRef(0);

  const clearIdleClose = useCallback(() => {
    if (idleTimer.current !== null) {
      clearTimeout(idleTimer.current);
      idleTimer.current = null;
    }
  }, []);

  const closeAudioContext = useCallback(() => {
    clearIdleClose();
    const audio = context.current;
    context.current = null;
    void audio?.close().catch(() => undefined);
  }, [clearIdleClose]);

  const scheduleIdleClose = useCallback(() => {
    clearIdleClose();
    idleTimer.current = setTimeout(() => {
      idleTimer.current = null;
      if (source.current !== null) return;
      closeAudioContext();
    }, VOICE_SAMPLE_CONTEXT_IDLE_MS);
  }, [clearIdleClose, closeAudioContext]);

  const halt = useCallback(() => {
    clearIdleClose();
    turn.current += 1;
    const playing = source.current;
    source.current = null;
    if (playing) {
      playing.onended = null;
      try { playing.stop(); } catch { /* already finished */ }
    }
  }, [clearIdleClose]);

  const stop = useCallback(() => {
    halt();
    setState(IDLE);
    scheduleIdleClose();
  }, [halt, scheduleIdleClose]);

  const play = useCallback((voice: string) => {
    halt();
    const mine = turn.current;
    const cacheEpochAtStart = sampleCacheEpoch;
    setState({ voice, phase: 'loading' });
    void (async () => {
      try {
        let buffer = touchDecodedSample(voice);
        const rawBytes = buffer ? null : bytesOf((await voicePreview(voice)).audio);
        if (turn.current !== mine || cacheEpochAtStart !== sampleCacheEpoch) return;
        context.current ??= new AudioContext();
        const audio = context.current;
        if (!buffer && rawBytes) {
          buffer = await audio.decodeAudioData(rawBytes);
          if (turn.current !== mine || cacheEpochAtStart !== sampleCacheEpoch || !buffer) return;
          rememberDecodedSample(voice, buffer);
        }
        if (turn.current !== mine || cacheEpochAtStart !== sampleCacheEpoch || !buffer) return;
        if (audio.state === 'suspended') await audio.resume();
        if (turn.current !== mine || cacheEpochAtStart !== sampleCacheEpoch) return;
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(audio.destination);
        node.onended = () => {
          if (turn.current === mine) {
            source.current = null;
            setState(IDLE);
            scheduleIdleClose();
          }
        };
        source.current = node;
        node.start();
        setState({ voice, phase: 'playing' });
      } catch (err: unknown) {
        if (turn.current === mine) {
          const notConfigured =
            typeof err === 'object' && err !== null && 'code' in err && err.code === 'voice_not_configured';
          setState({
            voice,
            phase: 'failed',
            reason: notConfigured ? 'not_configured' : 'generic',
          });
          scheduleIdleClose();
        }
      }
    })();
  }, [halt, scheduleIdleClose]);

  useEffect(() => {
    activeVoiceSampleMounts += 1;
    return () => {
      halt();
      activeVoiceSampleMounts = Math.max(0, activeVoiceSampleMounts - 1);
      if (activeVoiceSampleMounts === 0) {
        sampleCacheEpoch += 1;
        decoded.clear();
      }
      closeAudioContext();
    };
  }, [closeAudioContext, halt]);

  return { state, play, stop };
}
