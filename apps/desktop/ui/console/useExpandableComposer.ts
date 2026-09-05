import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { collapsesOnFocusOut } from './composer-focus.js';

const COLLAPSED_TEXTAREA_HEIGHT = 34;
const EXPANDED_TEXTAREA_MIN_HEIGHT = 84;
const EXPANDED_TEXTAREA_MAX_HEIGHT = 240;

/** Shared focus and geometry contract for workspace and plan prompts. */
export function useExpandableComposer({
  value,
  forceExpanded = false,
  onCollapse,
}: {
  value: string;
  forceExpanded?: boolean;
  onCollapse?: () => void;
}): {
  composerRef: React.RefObject<HTMLFormElement | null>;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  controlsExpanded: boolean;
  expand: () => void;
  onBlur: (event: React.FocusEvent<HTMLFormElement>) => void;
} {
  const [expanded, setExpanded] = useState(false);
  const composerRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const onCollapseRef = useRef(onCollapse);
  onCollapseRef.current = onCollapse;
  const controlsExpanded = expanded || forceExpanded;

  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;

    const minimum = controlsExpanded ? EXPANDED_TEXTAREA_MIN_HEIGHT : COLLAPSED_TEXTAREA_HEIGHT;
    const maximum = controlsExpanded
      ? Math.min(EXPANDED_TEXTAREA_MAX_HEIGHT, window.innerHeight * 0.3)
      : COLLAPSED_TEXTAREA_HEIGHT;
    input.style.height = '0px';
    const height = Math.max(minimum, Math.min(input.scrollHeight, maximum));
    input.style.height = `${height}px`;
    input.style.overflowY = input.scrollHeight > maximum ? 'auto' : 'hidden';
  }, [controlsExpanded, value]);

  useEffect(() => {
    const collapseWhenOutside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !composerRef.current?.contains(event.target)) {
        setExpanded(false);
        onCollapseRef.current?.();
      }
    };

    document.addEventListener('pointerdown', collapseWhenOutside, true);
    return () => document.removeEventListener('pointerdown', collapseWhenOutside, true);
  }, []);

  const expand = useCallback(() => setExpanded(true), []);
  const onBlur = useCallback((event: React.FocusEvent<HTMLFormElement>): void => {
    const composer = event.currentTarget;
    const collapse = collapsesOnFocusOut(
      event.relatedTarget,
      (target) => target instanceof Node && composer.contains(target),
    );
    if (!collapse) return;
    setExpanded(false);
    onCollapseRef.current?.();
  }, []);

  return { composerRef, textareaRef, controlsExpanded, expand, onBlur };
}
