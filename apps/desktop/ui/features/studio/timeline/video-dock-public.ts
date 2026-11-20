import { createElement } from 'react';
import {
  LazySurfaceBoundary,
  PaneLoadingFallback,
  lazyWithRetry,
} from '../../../components/LazySurface.js';
import type { DockShellProps } from './components/DockShell.js';

export type { DockShellProps } from './components/DockShell.js';

const LazyDockShell = lazyWithRetry(() => import('./components/DockShell.js'));

export function LazyTimelineDock(props: DockShellProps) {
  return createElement(LazySurfaceBoundary, {
    resetKeys: [props.projectId],
    title: 'Timeline preview ran into a problem',
    fallback: createElement(PaneLoadingFallback, { label: 'Loading timeline' }),
    children: createElement(LazyDockShell, props),
  });
}
