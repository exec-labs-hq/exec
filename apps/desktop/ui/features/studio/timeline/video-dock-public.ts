import { createElement } from 'react';
import {
  LazySurfaceBoundary,
  PaneLoadingFallback,
  lazyWithRetry,
} from '../../../components/LazySurface.js';
import type { DockShellProps } from './components/dock-shell-props.js';

export type { DockShellProps } from './components/dock-shell-props.js';

export { cancelPendingInspectorEdits, flushPendingInspectorEdits } from './runtime/pending-inspector-edits.js';
const LazyDockShell = lazyWithRetry(() => import('./components/DockShell.js'));

export function LazyTimelineDock(props: DockShellProps) {
  return createElement(LazySurfaceBoundary, {
    resetKeys: [props.projectId],
    title: 'Timeline preview ran into a problem',
    fallback: createElement(PaneLoadingFallback, { label: 'Loading timeline' }),
    children: createElement(LazyDockShell, props),
  });
}
