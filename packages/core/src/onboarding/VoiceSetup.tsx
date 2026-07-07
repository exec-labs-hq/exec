/**
 * VoiceSetup — confirm the voice stack and run a quick audio check (impl guide
 * §10 step 4). Minimal: shows the STT/TTS defaults and whether the voxd audio
 * engine binary is present; enter accepts, `s` disables voice (text-only).
 */

import React, { useMemo, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import { EngineClient } from '../audio/engineClient.js';
import { COLOR, GLYPH } from '../cli/shared/theme.js';

export function VoiceSetup({
  stt,
  tts,
  onDone,
}: {
  stt: string;
  tts: string;
  onDone: (sel: { voice: boolean }) => void;
}) {
  // Constructing an EngineClient only resolves the binary path — no process
  // is spawned, so this is a cheap presence check.
  const micOk = useMemo(() => new EngineClient().available, []);
  const [done, setDone] = useState(false);

  useInput((input, k) => {
    if (done) return;
    if (input === 's') {
      setDone(true);
      onDone({ voice: false });
    } else if (k.return) {
      setDone(true);
      onDone({ voice: micOk });
    }
  });

  return (
    <Box flexDirection="column">
      <Text color={COLOR.accent} bold>
        VOX setup · voice
      </Text>
      <Box flexDirection="column" marginTop={1}>
        <Text>
          speech-to-text{' '}
          <Text color={COLOR.accent}>
            {GLYPH.reasoningClosed} {stt}
          </Text>
        </Text>
        <Text>
          text-to-speech{' '}
          <Text color={COLOR.accent}>
            {GLYPH.reasoningClosed} {tts}
          </Text>
        </Text>
        <Text color={micOk ? COLOR.primary : COLOR.warn}>
          audio engine:{' '}
          {micOk ? 'found (voxd)' : 'not found — build it: cd engine && cargo build --release'}
        </Text>
      </Box>
      <Text color={COLOR.dim}>enter start s skip voice</Text>
    </Box>
  );
}
