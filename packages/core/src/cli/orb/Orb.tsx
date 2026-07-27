import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Text } from 'ink';
import type { ExecState } from '../../protocol/client.js';
import { colorize, renderOrb, stateAmp, stateSwirl } from './renderer.js';

interface OrbProps {
  state: ExecState;
  width: number;
  height: number;
  amp?: number;
}

export function Orb({ state, width, height, amp }: OrbProps) {
  const t = useRef(0);
  const dims = useMemo(
    () => ({
      cols: Math.max(24, Math.floor(width)),
      rows: Math.max(3, Math.floor(height)),
    }),
    [height, width],
  );
  const initialFrame = useMemo(
    () => renderFrame(state, dims.cols, dims.rows, 0, amp),
    [amp, dims.cols, dims.rows, state],
  );
  const [frame, setFrame] = useState(initialFrame);

  useEffect(() => {
    setFrame(renderFrame(state, dims.cols, dims.rows, t.current, amp));
    const fps = process.env.EXEC_LITE === '1' ? 12 : 18;
    const interval = setInterval(() => {
      t.current += 1 / fps;
      setFrame(renderFrame(state, dims.cols, dims.rows, t.current, amp));
    }, 1000 / fps);
    return () => clearInterval(interval);
  }, [amp, dims.cols, dims.rows, state]);

  return <Text>{frame}</Text>;
}

function renderFrame(state: ExecState, cols: number, rows: number, t: number, amp?: number): string {
  const level = stateAmp(state, t, amp);
  const swirl = stateSwirl(state);
  const grid = renderOrb(cols, rows, t, level, swirl);
  return colorize(grid, state, t);
}
