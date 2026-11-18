import { useCallback, useEffect, useRef, useState } from 'react';

import { useThemeMode } from '../../../../../components/AppTheme.js';
import {
  useCanvas,
  type CanvasApi,
  type CanvasDisplay,
} from '../../canvas/editor-public.js';
import { MarkdownSelectionPopover } from './MarkdownSelectionPopover.js';

export interface MarkdownSourceCanvasProps {
  value: string;
  onChange: (value: string) => void;
  readOnly: boolean;
  placeholder: string;
  display: CanvasDisplay;
  apiRef: { current: CanvasApi | null };
  protectChecklist: boolean;
  onSaveRequest: () => void;
}

/** Canvas host and selection controls for source-mode workspace Markdown. */
export function MarkdownSourceCanvas({
  value,
  onChange,
  readOnly,
  placeholder,
  display,
  apiRef,
  protectChecklist,
  onSaveRequest,
}: MarkdownSourceCanvasProps): React.JSX.Element {
  const { mode } = useThemeMode();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [selectionKey, setSelectionKey] = useState<string | null>(null);

  const handleSelectionChange = useCallback(
    (selection: { section: string; text: string } | null) => {
      setSelectionKey(
        selection && !readOnly ? `${selection.section}:${selection.text.length}` : null,
      );
    },
    [readOnly],
  );

  const { containerRef, api } = useCanvas({
    value,
    onChange,
    onSelectionChange: handleSelectionChange,
    readOnly,
    placeholder,
    dark: mode === 'dark',
    protectChecklist,
    onSaveRequest,
  });

  useEffect(() => {
    apiRef.current = api;
    return () => {
      apiRef.current = null;
    };
  }, [api, apiRef]);

  useEffect(() => {
    api.setDisplay(display);
  }, [api, display]);

  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      hostRef.current = element;
      containerRef(element);
    },
    [containerRef],
  );

  return (
    <div>
      <div ref={attach} />
      {selectionKey !== null && (
        <MarkdownSelectionPopover host={hostRef} api={api} selectionKey={selectionKey} />
      )}
    </div>
  );
}
