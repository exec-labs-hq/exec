import { useMemo, useRef, type MutableRefObject } from 'react';
import { Compartment, type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { EMPTY_STRUCTURE, type CanvasStructure } from '../structure/model.js';
import type { CanvasDisplay, UseCanvasOptions } from './contracts.js';

export interface CanvasRuntimeRefs {
  viewRef: MutableRefObject<EditorView | null>;
  presentationRef: MutableRefObject<Compartment>;
  editabilityRef: MutableRefObject<Compartment>;
  highlightTimerRef: MutableRefObject<number>;
  structureTimerRef: MutableRefObject<number>;
  activeHeadingRef: MutableRefObject<string | null>;
  spyFrameRef: MutableRefObject<number>;
  displayRef: MutableRefObject<CanvasDisplay>;
  structureRef: MutableRefObject<CanvasStructure>;
  onChangeRef: MutableRefObject<UseCanvasOptions['onChange']>;
  onSelectionChangeRef: MutableRefObject<UseCanvasOptions['onSelectionChange']>;
  onStructureChangeRef: MutableRefObject<UseCanvasOptions['onStructureChange']>;
  onActiveHeadingChangeRef: MutableRefObject<UseCanvasOptions['onActiveHeadingChange']>;
  valueRef: MutableRefObject<string>;
  readOnlyRef: MutableRefObject<boolean>;
  darkRef: MutableRefObject<boolean>;
  onChecklistEditBlockedRef: MutableRefObject<UseCanvasOptions['onChecklistEditBlocked']>;
  onSaveRequestRef: MutableRefObject<UseCanvasOptions['onSaveRequest']>;
}

export function useCanvasRefs(options: UseCanvasOptions): CanvasRuntimeRefs {
  const viewRef = useRef<EditorView | null>(null);
  const presentationRef = useRef(new Compartment());
  const editabilityRef = useRef(new Compartment());
  const highlightTimerRef = useRef(0);
  const structureTimerRef = useRef(0);
  const activeHeadingRef = useRef<string | null>(null);
  const spyFrameRef = useRef(0);
  const displayRef = useRef<CanvasDisplay>('document');
  const structureRef = useRef<CanvasStructure>(EMPTY_STRUCTURE);
  const onChangeRef = useRef(options.onChange);
  const onSelectionChangeRef = useRef(options.onSelectionChange);
  const onStructureChangeRef = useRef(options.onStructureChange);
  const onActiveHeadingChangeRef = useRef(options.onActiveHeadingChange);
  const valueRef = useRef(options.value);
  const readOnlyRef = useRef(options.readOnly ?? false);
  const darkRef = useRef(options.dark);
  const onChecklistEditBlockedRef = useRef(options.onChecklistEditBlocked);
  const onSaveRequestRef = useRef(options.onSaveRequest);

  onChangeRef.current = options.onChange;
  onSelectionChangeRef.current = options.onSelectionChange;
  onStructureChangeRef.current = options.onStructureChange;
  onActiveHeadingChangeRef.current = options.onActiveHeadingChange;
  valueRef.current = options.value;
  readOnlyRef.current = options.readOnly ?? false;
  darkRef.current = options.dark;
  onChecklistEditBlockedRef.current = options.onChecklistEditBlocked;
  onSaveRequestRef.current = options.onSaveRequest;

  return useMemo(
    () => ({
      viewRef,
      presentationRef,
      editabilityRef,
      highlightTimerRef,
      structureTimerRef,
      activeHeadingRef,
      spyFrameRef,
      displayRef,
      structureRef,
      onChangeRef,
      onSelectionChangeRef,
      onStructureChangeRef,
      onActiveHeadingChangeRef,
      valueRef,
      readOnlyRef,
      darkRef,
      onChecklistEditBlockedRef,
      onSaveRequestRef,
    }),
    [],
  );
}
