import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { IntelligentUiBlock } from '../components/IntelligentUiBlock.js';
import { clearViewStateForTests } from '../model/state-store.js';
import { IntelligentUiHostContext, type IntelligentUiHost } from '../runtime/host.js';
import { lessonVoice } from '../runtime/lesson-voice.js';

vi.mock('../../../platform/tauri/window.js', () => ({ openExternalUrl: vi.fn() }));

const LESSON = `<lesson title="Tides">
  <scene say="First idea." title="Pull"><text>Alpha</text></scene>
  <scene say="Second idea."><steps items={["One", "Two", "Three"]} active={2}/><reveal prompt="Guess?"><text>Answer text</text></reveal></scene>
  <scene say="Third idea."><flow items={["A", "B"]}/><graph nodes={["x", "y"]} edges={[["x", "y"]]}/></scene>
</lesson>`;

let host: HTMLDivElement;
let root: Root;
const flush = async (): Promise<void> => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  clearViewStateForTests();
});

afterEach(async () => {
  await act(async () => root.unmount());
  lessonVoice.stopAll(false);
  host.remove();
});

const mount = (source: string, options: { streaming?: boolean; stateKey?: string | null; hostPort?: IntelligentUiHost } = {}): Promise<void> => act(async () => {
  root.render(
    <IntelligentUiHostContext.Provider value={options.hostPort ?? {}}>
      <IntelligentUiBlock source={source} streaming={options.streaming ?? false} stateKey={options.stateKey ?? null} />
    </IntelligentUiHostContext.Provider>,
  );
});
const button = (label: string): HTMLButtonElement => [...host.querySelectorAll('button')].find((el) => el.textContent?.includes(label) || el.getAttribute('aria-label') === label)!;
const click = (el: HTMLElement): Promise<void> => act(async () => { el.click(); });

describe('Lesson without a voice', () => {
  test('shows one scene at a time and lets the person step through them', async () => {
    await mount(LESSON);
    expect(host.textContent).toContain('Alpha');
    expect(host.textContent).not.toContain('Second idea');
    expect(host.textContent).toContain('1 of 3');
    expect(button('Previous scene').disabled).toBe(true);

    await click(button('Next scene'));
    expect(host.textContent).toContain('2 of 3');
    expect(host.textContent).not.toContain('Alpha');
    expect(host.querySelector('[aria-current="step"]')?.textContent).toContain('Two');

    await click(button('Next scene'));
    expect(button('Next scene').disabled).toBe(true);
    expect(host.querySelector('svg')).not.toBeNull();
    await click(button('Previous scene'));
    expect(host.textContent).toContain('2 of 3');
  });

  test('a prediction keeps its answer hidden until asked', async () => {
    await mount(LESSON);
    await click(button('Next scene'));
    expect(host.textContent).toContain('Guess?');
    expect(host.textContent).not.toContain('Answer text');
    await click(button('Show answer'));
    expect(host.textContent).toContain('Answer text');
  });

  test('Simplify asks for that scene again, in the person\'s name, and only where the surface can send', async () => {
    const send = vi.fn();
    await mount(LESSON, { hostPort: { send } });
    await click(button('Next scene'));
    await click(button('Simplify'));
    expect(send).toHaveBeenCalledWith('Can you explain scene 2 of "Tides" more simply?');

    await mount(LESSON, { hostPort: {} });
    expect(host.textContent).not.toContain('Simplify');
  });

  test('while the lesson streams in, the count says more may come and an unfinished scene is still shown', async () => {
    await mount('<lesson title="T"><scene say="One."><text>Alpha</text></scene><scene say="Two."><text>Be', { streaming: true });
    expect(host.textContent).toContain('1 of 2+');
    await click(button('Next scene'));
    expect(host.textContent).toContain('Be');
  });

  test('a lesson that streams in from nothing renders at every step without breaking the order of hooks', async () => {
    const source = '<lesson title="T"><scene say="One."><text>Alpha</text></scene><scene say="Two."><text>Beta</text></scene></lesson>';
    for (let end = 0; end <= source.length; end += 7) {
      await mount(source.slice(0, end), { streaming: true, stateKey: 'turn:item#stream' });
    }
    await mount(source, { streaming: false, stateKey: 'turn:item#stream' });
    expect(host.textContent).toContain('1 of 2');
    expect(host.textContent).toContain('Alpha');
  });

  test('a lesson with no scene yet says it is getting ready', async () => {
    await mount('<lesson title="Tides">', { streaming: true });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Tides');
  });

  test('Simplify names the lesson and scene title and enforces a 1.5s click cooldown', async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      await mount(LESSON, { hostPort: { send: (m) => sent.push(m) } });
      const simplify = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Simplify')!;
      await act(async () => simplify().click());
      expect(sent).toEqual(['Can you explain scene 1 ("Pull") of "Tides" more simply?']);
      expect(simplify().disabled).toBe(true);
      await act(async () => simplify().click());
      expect(sent).toHaveLength(1);
      await act(async () => { vi.advanceTimersByTime(1_500); });
      expect(simplify().disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test('keeps keyboard focus inside Lesson/Reveal when controls disable or unmount, and suppresses aria-live while streaming', async () => {
    await mount('<lesson title="T"><scene say="One."><text>A</text></scene></lesson>', { streaming: true });
    expect(host.querySelector('[aria-live="polite"]')).toBeNull();

    await mount(LESSON);
    await click(button('Next scene'));
    const showAnswer = button('Show answer');
    showAnswer.focus();
    await click(showAnswer);
    expect(host.contains(document.activeElement)).toBe(true);

    const next = button('Next scene');
    next.focus();
    await click(next);
    expect(next.disabled).toBe(true);
    expect(document.activeElement).toBe(button('Previous scene'));
  });
});

describe('Lesson with a voice', () => {
  const ports = { narrate: vi.fn(async (_id: string, _text: string) => undefined), interrupt: vi.fn() };

  beforeEach(() => {
    ports.narrate.mockClear();
    ports.interrupt.mockClear();
    lessonVoice.attach(ports);
  });

  const allowSpokenTurn = async (conversationId: string, turnId = 'turn'): Promise<void> => {
    await lessonVoice.begin(conversationId, `req-${turnId}`);
    lessonVoice.allowTurn(conversationId, `req-${turnId}`, turnId);
  };

  test('a scene appears only when its sentence is heard, and the lesson follows the voice', async () => {
    await allowSpokenTurn('c1');
    await mount(LESSON, { stateKey: 'turn:item#0', hostPort: { conversationId: 'c1' } });
    await flush();
    expect(ports.narrate).toHaveBeenCalledWith('turn:item#0/0:0', 'First idea.');
    expect(host.textContent).not.toContain('Alpha');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Tides');

    await act(async () => { lessonVoice.hear('turn:item#0/0:0', 'started'); await flush(); });
    expect(host.textContent).toContain('Alpha');
    expect(host.textContent).toContain('Stop voice');

    await act(async () => { lessonVoice.hear('turn:item#0/0:0', 'ended'); lessonVoice.hear('turn:item#0/0:1', 'started'); await flush(); });
    expect(host.textContent).toContain('2 of 3');
    expect(host.textContent).not.toContain('Alpha');
  });

  test('taking over with Next stops the voice and keeps the person where they chose', async () => {
    await allowSpokenTurn('c1');
    await mount(LESSON, { stateKey: 'turn:item#1', hostPort: { conversationId: 'c1' } });
    await act(async () => { lessonVoice.hear('turn:item#1/0:0', 'started'); await flush(); });

    await click(button('Next scene'));
    expect(ports.interrupt).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('2 of 3');
    expect(host.textContent).not.toContain('Stop voice');
    await act(async () => { lessonVoice.hear('turn:item#1/0:1', 'started'); await flush(); });
    expect(host.textContent).toContain('2 of 3');
  });

  test('a lesson still being written hands on only the scenes that are finished', async () => {
    await allowSpokenTurn('c1');
    const partial = '<lesson title="T"><scene say="One."><text>Alpha</text></scene><scene say="Two."><text>Be';
    await mount(partial, { streaming: true, stateKey: 'turn:item#2', hostPort: { conversationId: 'c1' } });
    await flush();
    expect(ports.narrate.mock.calls.map((call) => call[1])).toEqual(['One.']);
  });

  test('a lesson in a conversation with no spoken request stays silent and steppable', async () => {
    await mount(LESSON, { stateKey: 'turn:item#3', hostPort: { conversationId: 'typed' } });
    await flush();
    expect(ports.narrate).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Alpha');
  });

  test('remounting the view does not start the lesson again', async () => {
    await allowSpokenTurn('c1');
    const options = { stateKey: 'turn:item#4', hostPort: { conversationId: 'c1' } };
    await mount(LESSON, options);
    await flush();
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(LESSON, options);
    await flush();
    expect(ports.narrate.mock.calls.filter((call) => call[0] === 'turn:item#4/0:0')).toHaveLength(1);
  });

  test('hides Stop voice once the final scene finishes naturally and does not re-update the conductor on scene step renders', async () => {
    await allowSpokenTurn('c1');
    const twoScene = '<lesson title="T"><scene say="One."><text>Alpha</text></scene><scene say="Two."><text>Beta</text></scene></lesson>';
    await mount(twoScene, { stateKey: 'turn:item#5', hostPort: { conversationId: 'c1' } });
    await flush();
    const conductor = lessonVoice.conductorFor('turn:item#5/0', 'c1')!;
    const updateSpy = vi.spyOn(conductor, 'update');

    await act(async () => { lessonVoice.hear('turn:item#5/0:0', 'started'); await flush(); });
    expect(host.textContent).toContain('Stop voice');
    expect(updateSpy).not.toHaveBeenCalled();

    await act(async () => {
      lessonVoice.hear('turn:item#5/0:0', 'ended');
      lessonVoice.hear('turn:item#5/0:1', 'started');
      await flush();
    });
    expect(updateSpy).not.toHaveBeenCalled();

    await act(async () => { lessonVoice.hear('turn:item#5/0:1', 'ended'); await flush(); });
    expect(host.textContent).not.toContain('Stop voice');
    expect(ports.interrupt).not.toHaveBeenCalled();
  });

  test('shows that narration is not playing and omits Stop voice when a scene line is skipped', async () => {
    await allowSpokenTurn('c1');
    await mount(LESSON, { stateKey: 'turn:item#6', hostPort: { conversationId: 'c1' } });
    await flush();

    await act(async () => { lessonVoice.hear('turn:item#6/0:0', 'skipped'); await flush(); });
    expect(host.textContent).toContain('Alpha');
    expect(host.textContent).toContain('Narration is not playing');
    expect(host.textContent).not.toContain('Stop voice');
  });

  test('separates stateKey from element path so slash-containing stateKeys never collide on conductor identity', async () => {
    await allowSpokenTurn('c1', 'turn/a');
    await mount('<card><lesson title="First"><scene say="Alpha line."><text>One</text></scene></lesson></card>', {
      stateKey: 'turn/a:doc',
      hostPort: { conversationId: 'c1' },
    });
    await flush();
    await mount('<lesson title="Second"><scene say="Beta line."><text>Two</text></scene></lesson>', {
      stateKey: 'turn/a:doc/0',
      hostPort: { conversationId: 'c1' },
    });
    await flush();
    expect(ports.narrate.mock.calls.map((call) => call[1])).toEqual(['Alpha line.', 'Beta line.']);
  });
});
