import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

/**
 * The paint fence is a release contract, not a detail: work scheduled through
 * it must not run until the person can see the frame that was committed.
 * A single animation frame runs *before* that paint, which is exactly the bug
 * this guards against.
 */
interface FrameHarness {
  run: () => void;
  pending: () => number;
}

function installFrames(): FrameHarness {
  let nextHandle = 1;
  let queue = new Map<number, FrameRequestCallback>();
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback): number => {
    const handle = nextHandle;
    nextHandle += 1;
    queue.set(handle, callback);
    return handle;
  }) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = (handle: number): void => {
    queue.delete(handle);
  };
  return {
    // One frame: every callback queued before it runs, then the browser paints.
    run: () => {
      const due = queue;
      queue = new Map();
      for (const callback of due.values()) callback(performance.now());
    },
    pending: () => queue.size,
  };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
  Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
});

test('work waits for the frame after the one that painted the commit', async () => {
  const frames = installFrames();
  const { afterNextPaint } = await import('../ui/components/hooks/paint.js');
  let ran = 0;

  afterNextPaint(() => { ran += 1; });
  assert.equal(ran, 0, 'nothing runs while the commit is still unpainted');

  frames.run();
  assert.equal(ran, 0, 'the first frame runs before paint, so it is too early');

  frames.run();
  assert.equal(ran, 1, 'the frame after the paint is the earliest safe moment');

  frames.run();
  assert.equal(ran, 1, 'the work is one shot');
});

test('cancelling before the fence clears both pending frames', async () => {
  const frames = installFrames();
  const { afterNextPaint } = await import('../ui/components/hooks/paint.js');
  let ran = 0;

  const cancelEarly = afterNextPaint(() => { ran += 1; });
  cancelEarly();
  frames.run();
  frames.run();
  assert.equal(ran, 0, 'cancelled before the first frame');
  assert.equal(frames.pending(), 0, 'no frame is left queued');

  const cancelLate = afterNextPaint(() => { ran += 1; });
  frames.run();
  cancelLate();
  frames.run();
  assert.equal(ran, 0, 'cancelled between the two frames');
  assert.equal(frames.pending(), 0);
});
