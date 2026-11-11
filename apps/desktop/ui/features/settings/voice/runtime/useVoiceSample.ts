import { useCallback, useEffect, useRef, useState } from 'react';

import { voicePreview } from '../../../../platform/tauri/voice-settings.js';

type SampleState = { voice: string | null; phase: 'idle' | 'loading' | 'playing' | 'failed' };

const IDLE: SampleState = { voice: null, phase: 'idle' };
const decoded = new Map<string, AudioBuffer>();

function bytesOf(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * Plays a short spoken sample of a voice, one at a time. Starting another sample, or leaving the
 * page, stops the one playing. A decoded sample is kept, so hearing it again is instant.
 */
export function useVoiceSample(): {
  state: SampleState;
  play: (voice: string) => void;
  stop: () => void;
} {
  const [state, setState] = useState<SampleState>(IDLE);
  const context = useRef<AudioContext | null>(null);
  const source = useRef<AudioBufferSourceNode | null>(null);
  const turn = useRef(0);

  const halt = useCallback(() => {
    turn.current += 1;
    const playing = source.current;
    source.current = null;
    if (playing) {
      playing.onended = null;
      try { playing.stop(); } catch { /* already finished */ }
    }
  }, []);

  const stop = useCallback(() => {
    halt();
    setState(IDLE);
  }, [halt]);

  const play = useCallback((voice: string) => {
    halt();
    const mine = turn.current;
    setState({ voice, phase: 'loading' });
    void (async () => {
      try {
        context.current ??= new AudioContext();
        const audio = context.current;
        let buffer = decoded.get(voice);
        if (!buffer) {
          const sample = await voicePreview(voice);
          buffer = await audio.decodeAudioData(bytesOf(sample.audio));
          decoded.set(voice, buffer);
        }
        if (turn.current !== mine) return;
        if (audio.state === 'suspended') await audio.resume();
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(audio.destination);
        node.onended = () => {
          if (turn.current === mine) {
            source.current = null;
            setState(IDLE);
          }
        };
        source.current = node;
        node.start();
        setState({ voice, phase: 'playing' });
      } catch {
        if (turn.current === mine) setState({ voice, phase: 'failed' });
      }
    })();
  }, [halt]);

  useEffect(() => () => {
    halt();
    void context.current?.close();
  }, [halt]);

  return { state, play, stop };
}
