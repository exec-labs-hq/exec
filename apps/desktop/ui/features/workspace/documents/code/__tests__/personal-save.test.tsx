import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { CodeEditor, type CodeEditorProps } from '../CodeEditor.js';

vi.mock('@monaco-editor/react', () => ({ default: () => null }));
vi.mock('../../monaco/workers.js', () => ({ monacoLanguage: (language: string) => language }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('personal file Save is visible, uses the existing save path, and disables during a pending save', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  let finish!: () => void;
  const onSave = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
  const props: CodeEditorProps = {
    tab: { id: 'file', kind: 'edit', title: 'Report', path: 'personal://t/f', content: 'changed', savedContent: 'old',
      language: 'markdown', dirty: true, readOnly: false, personalSha256: 'sha', metadata: null, error: null, hasErrors: false },
    worktreePath: null, bottomInset: 0, onChange: vi.fn(), onSave, onDiagnosticsChange: vi.fn(),
  };
  try {
    await act(async () => root.render(<CodeEditor {...props} />));
    const button = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Save');
    expect(button).toBeDefined();
    await act(async () => button!.click());
    expect(onSave).toHaveBeenCalledOnce();
    expect(button!.disabled).toBe(true);
    await act(async () => finish());
    await act(async () => root.render(<CodeEditor {...props} tab={{ ...props.tab, dirty: false }} />));
    expect(button!.disabled).toBe(true);
  } finally { act(() => root.unmount()); host.remove(); }
});
