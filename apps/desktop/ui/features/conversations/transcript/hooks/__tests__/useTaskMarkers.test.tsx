import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { useTaskMarkers } from '../useTaskMarkers.js';

let host: HTMLDivElement;
let root: Root;
let current: ReturnType<typeof useTaskMarkers> | null = null;

function Probe({
  conversationId,
  taskId,
  title,
  lastEntryKey,
}: {
  conversationId: string;
  taskId: string | null;
  title: string;
  lastEntryKey: string | null;
}): React.JSX.Element {
  current = useTaskMarkers({
    conversationId,
    currentTask: taskId ? { execTaskId: taskId, title } : null,
    lastEntryKey,
  });
  return <span />;
}

async function render(props: React.ComponentProps<typeof Probe>): Promise<void> {
  await act(async () => {
    root.render(<Probe {...props} />);
    await Promise.resolve();
  });
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('anchors each task once at the transcript entry current when it was first observed', async () => {
  await render({ conversationId: 'conversation_1', taskId: 'T1', title: 'First task', lastEntryKey: 'entry_1' });
  expect(current?.markersAfterEntry.get('entry_1')).toEqual([{
    execTaskId: 'T1', title: 'First task', afterEntryKey: 'entry_1',
  }]);

  await render({ conversationId: 'conversation_1', taskId: 'T1', title: 'First task', lastEntryKey: 'entry_2' });
  expect(current?.markersAfterEntry.get('entry_1')).toHaveLength(1);
  expect(current?.markersAfterEntry.get('entry_2')).toBeUndefined();

  await render({ conversationId: 'conversation_1', taskId: 'T2', title: 'Second task', lastEntryKey: 'entry_2' });
  expect(current?.markersAfterEntry.get('entry_2')).toEqual([{
    execTaskId: 'T2', title: 'Second task', afterEntryKey: 'entry_2',
  }]);
});

test('fences marker state at the conversation boundary even when the task identity is stable', async () => {
  await render({ conversationId: 'conversation_1', taskId: 'T1', title: 'Task', lastEntryKey: 'entry_1' });
  await render({ conversationId: 'conversation_2', taskId: 'T1', title: 'Task', lastEntryKey: null });

  expect(current?.markersAfterEntry.size).toBe(0);
  expect(current?.leadingMarkers).toEqual([{
    execTaskId: 'T1', title: 'Task', afterEntryKey: null,
  }]);
});
