import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, test, vi } from 'vitest';
import { CodeEditor, type CodeEditorProps } from '../CodeEditor.js';

// The editor holds text that React has not rendered yet, as on a slow machine where the tab became
// dirty 30 to 90 ms after the keystroke. The shortcut must save the editor's text, not the last render's.
const mounted: { save?: () => void; text: string } = { text: '' };
const fakeMonaco = {
  KeyMod: { CtrlCmd: 2048 }, KeyCode: { KeyS: 49 }, MarkerSeverity: { Error: 8 },
  editor: { onDidChangeMarkers: () => ({ dispose: () => undefined }), getModelMarkers: () => [], setTheme: () => undefined },
};
vi.mock('@monaco-editor/react', async () => {
  const { useEffect } = await import('react');
  return {
    default: ({ onMount }: { onMount: (editor: unknown, monaco: unknown) => void }) => {
      // Mount once with stable objects: CodeEditor stores the monaco instance in state, so a new
      // object per call would render forever.
      useEffect(() => {
        const editor = {
          addCommand: (_keys: number, run: () => void) => { mounted.save = run; },
          getValue: () => mounted.text,
          getModel: () => null,
          onDidChangeModel: () => ({ dispose: () => undefined }),
        };
        onMount(editor, fakeMonaco);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return null;
    },
  };
});
vi.mock('../../monaco/workers.js', () => ({ monacoLanguage: (language: string) => language }));
vi.mock('../../monaco/theme.js', () => ({ defineExecMonacoTheme: () => undefined, EXEC_MONACO_THEME: 'exec' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const render = async (props: CodeEditorProps): Promise<() => void> => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<CodeEditor {...props} />));
  return () => { act(() => root.unmount()); host.remove(); };
};
const propsFor = (content: string, dirty: boolean, onSave: CodeEditorProps['onSave']): CodeEditorProps => ({
  tab: { id: 'file', kind: 'edit', title: 'a.ts', path: '/w/a.ts', content, savedContent: 'saved', language: 'typescript',
    dirty, readOnly: false, metadata: null, error: null, hasErrors: false },
  worktreePath: '/w', bottomInset: 0, onChange: vi.fn(), onSave, onDiagnosticsChange: vi.fn(),
});

beforeEach(() => { mounted.save = undefined; mounted.text = ''; });

test('Cmd+S right after typing saves the editor text even though the tab still renders clean', async () => {
  const onSave = vi.fn(async () => undefined);
  const unmount = await render(propsFor('saved', false, onSave));
  mounted.text = 'saved plus a keystroke React has not rendered';
  await act(async () => mounted.save!());
  expect(onSave).toHaveBeenCalledExactlyOnceWith('saved plus a keystroke React has not rendered');
  unmount();
});

test('Cmd+S saves the newest text, not the stale content of an already dirty tab', async () => {
  const onSave = vi.fn(async () => undefined);
  const unmount = await render(propsFor('saved plus first edit', true, onSave));
  mounted.text = 'saved plus first edit plus second edit';
  await act(async () => mounted.save!());
  expect(onSave).toHaveBeenCalledExactlyOnceWith('saved plus first edit plus second edit');
  unmount();
});

test('Cmd+S with nothing changed since the last save does not write', async () => {
  const onSave = vi.fn(async () => undefined);
  const unmount = await render(propsFor('saved', false, onSave));
  mounted.text = 'saved';
  await act(async () => mounted.save!());
  expect(onSave).not.toHaveBeenCalled();
  unmount();
});
