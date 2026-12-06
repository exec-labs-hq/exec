import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { useDiffEditorLifecycle } from '../hooks/useDiffEditorLifecycle.js';

vi.mock('../../documents/monaco/theme.js', () => ({ defineExecMonacoTheme: () => undefined, EXEC_MONACO_THEME: 'exec' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Cmd+S in the diff editor's edit mode must save what the editor holds, not the last rendered tab.
test('Cmd+S saves the editor text that React has not rendered yet', async () => {
  const onSave = vi.fn(async () => undefined);
  let mountEditor!: ReturnType<typeof useDiffEditorLifecycle>['mountEditor'];
  function Harness(): null {
    ({ mountEditor } = useDiffEditorLifecycle({
      monaco: null, onSave, setMonaco: vi.fn(), setSaveError: vi.fn(), title: 'a.ts', diffEditorRef: { current: null },
    }));
    return null;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<Harness />));
  let command!: () => void;
  const editor = { addCommand: (_keys: number, run: () => void) => { command = run; }, getValue: () => 'newest text' };
  const monaco = { KeyMod: { CtrlCmd: 2048 }, KeyCode: { KeyS: 49 }, editor: { defineTheme: vi.fn(), setTheme: vi.fn() } };
  mountEditor(editor as never, monaco as never);
  await act(async () => command());
  expect(onSave).toHaveBeenCalledExactlyOnceWith('newest text');
  act(() => root.unmount());
  host.remove();
});
