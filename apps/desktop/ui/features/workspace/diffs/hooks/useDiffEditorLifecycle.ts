import { useCallback, useEffect, useRef } from 'react';
import type { DiffOnMount, Monaco, OnMount } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';

import { errorMessage } from '../../../../platform/tauri/operations.js';
import { defineExecMonacoTheme, EXEC_MONACO_THEME } from '../../documents/monaco/theme.js';

interface UseDiffEditorLifecycleOptions {
  monaco: Monaco | null;
  /** `content` is the editor's own text, which React may not have rendered yet when Cmd+S fires. */
  onSave: (content?: string) => Promise<void>;
  setMonaco: (monaco: Monaco) => void;
  setSaveError: (error: string | null) => void;
  title: string;
  diffEditorRef: React.MutableRefObject<MonacoEditor.IStandaloneDiffEditor | null>;
}

/** Owns Monaco theme updates and the Cmd+S save boundary for a diff tab. */
export function useDiffEditorLifecycle({ monaco, onSave, setMonaco, setSaveError, title, diffEditorRef }: UseDiffEditorLifecycleOptions): {
  mountDiffEditor: DiffOnMount;
  mountEditor: OnMount;
} {
  const saveRef = useRef(onSave);
  const titleRef = useRef(title);
  saveRef.current = onSave;
  titleRef.current = title;

  useEffect(() => {
    if (!monaco) return;
    const refresh = (): void => {
      defineExecMonacoTheme(monaco);
      monaco.editor.setTheme(EXEC_MONACO_THEME);
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [monaco]);

  const mountEditor = useCallback<OnMount>((editor, instance) => {
    setMonaco(instance);
    defineExecMonacoTheme(instance);
    editor.addCommand(instance.KeyMod.CtrlCmd | instance.KeyCode.KeyS, () => {
      setSaveError(null);
      void saveRef.current(editor.getValue()).catch((error: unknown) =>
        setSaveError(errorMessage(error, `Couldn't save ${titleRef.current}. Try again.`)),
      );
    });
  }, [setMonaco, setSaveError]);

  const mountDiffEditor = useCallback<DiffOnMount>((editor, instance) => {
    diffEditorRef.current = editor;
    setMonaco(instance);
  }, [diffEditorRef, setMonaco]);

  return { mountDiffEditor, mountEditor };
}
