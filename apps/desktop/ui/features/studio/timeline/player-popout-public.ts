import { createElement } from 'react';
import {
  LazySurfaceBoundary,
  PaneLoadingFallback,
  lazyWithRetry,
} from '../../../components/LazySurface.js';
import type { PlayerPopoutProps } from './components/PlayerPopout.js';

export type { PlayerPopoutProps } from './components/PlayerPopout.js';

const LazyPlayerPopout = lazyWithRetry(() => import('./components/PlayerPopout.js'));

export function PlayerPopoutWindow(props: PlayerPopoutProps) {
  return createElement(LazySurfaceBoundary, {
    resetKeys: [props.payload.projectId],
    title: 'Preview window ran into a problem',
    fallback: createElement(PaneLoadingFallback, { label: 'Loading player' }),
    children: createElement(LazyPlayerPopout, props),
  });
}
