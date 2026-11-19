import { useEffect, useRef, useState } from 'react';

import { useExpandableComposer } from './useExpandableComposer.js';
import type { HomeWorkMode } from '../model/contracts.js';

type ComposerPicker = 'accessory' | 'destination' | 'harness' | 'model' | 'repository' | null;
type HomeNotice = 'free-flow' | 'terminal-repository-required' | null;

/** Owns picker, focus, and notice lifecycle around a rendered Composer. */
export function useComposerPresentationState({
  focusRequest,
  isWorking,
  text,
  onHomeWorkModeChange,
}: {
  focusRequest?: number;
  isWorking: boolean;
  text: string;
  onHomeWorkModeChange?: (mode: HomeWorkMode) => void;
}) {
  const [picker, setPicker] = useState<ComposerPicker>(null);
  const [conversationOpening, setConversationOpening] = useState(false);
  const [repositorySearch, setRepositorySearch] = useState('');
  const [homeNotice, setHomeNotice] = useState<HomeNotice>(null);
  const [focusCallout, setFocusCallout] = useState(false);
  const chooseHomeWorkMode = (mode: HomeWorkMode): void => {
    onHomeWorkModeChange?.(mode);
    setHomeNotice(mode === 'free-flow' ? 'free-flow' : null);
    setPicker(null);
  };
  const { composerRef, textareaRef: inputRef, controlsExpanded, expand, onBlur } = useExpandableComposer({
    value: text,
    forceExpanded: isWorking,
    onCollapse: () => setFocusCallout(false),
  });
  const selectorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusRequest) return;
    setFocusCallout(true);
    inputRef.current?.focus();
  }, [focusRequest]);
  useEffect(() => {
    if (!picker) return;
    const closeWhenOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !selectorRef.current?.contains(event.target)) setPicker(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPicker(null);
    };
    document.addEventListener('pointerdown', closeWhenOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeWhenOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [picker]);
  useEffect(() => {
    if (!homeNotice) return;
    const timeout = window.setTimeout(() => setHomeNotice(null), 4_000);
    return () => window.clearTimeout(timeout);
  }, [homeNotice]);

  return {
    composerRef,
    chooseHomeWorkMode,
    conversationOpening,
    controlsExpanded,
    expand,
    focusCallout,
    homeNotice,
    inputRef,
    onBlur,
    picker,
    repositorySearch,
    selectorRef,
    setConversationOpening,
    setHomeNotice,
    setPicker,
    setRepositorySearch,
  };
}
