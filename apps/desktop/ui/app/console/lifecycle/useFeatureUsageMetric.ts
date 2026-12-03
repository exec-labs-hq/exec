import { useEffect, useRef } from 'react';

import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { WorkspaceTab, WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import { metrics, type MetricLabels } from '../../../platform/metrics/index.js';
import { parseConsoleRoute } from '../model/route.js';

type Feature = MetricLabels['exec_ui_feature_used_total']['feature'];

const ROUTE_FEATURES: Readonly<Record<string, Feature>> = {
  home: 'home',
  live: 'live',
  settings: 'settings',
  plans: 'plans',
  library: 'library',
  'voice-history': 'voice_history',
  loops: 'loops',
  memory: 'memory',
};

const TAB_FEATURES: Readonly<Record<string, Feature>> = {
  chat: 'chat', edit: 'edit', diff: 'diff', terminal: 'terminal', markdown: 'markdown', output: 'output',
  browser: 'browser', canvas: 'canvas', computer: 'computer', artifact: 'artifact', preview: 'preview',
};

/** The product surface a route belongs to, or null for one that is not measured. */
export function featureForRoute(route: string): Feature | null {
  if (route === 'notifications') return 'notifications';
  return ROUTE_FEATURES[parseConsoleRoute(route).kind] ?? null;
}

/** The product surface an open tab kind belongs to, or null for one that is not measured. */
export function featureForTabKind(kind: string | undefined): Feature | null {
  return (kind && TAB_FEATURES[kind]) || null;
}

/** The product surface a workspace tab belongs to, separating the video editor from the design canvas. */
export function featureForTab(tab: WorkspaceTab | null | undefined): Feature | null {
  if (!tab) return null;
  if (tab.kind === 'canvas' && isEditorSurface(tab)) return 'video_editor';
  return featureForTabKind(tab.kind);
}

/**
 * Counts each time a person enters a surface: a route, a primary tab, or a split
 * pane. Moving between two threads, or two terminals, stays inside one surface
 * and is not counted again. Only the surface name leaves this hook, never an id
 * or a title.
 */
export function useFeatureUsageMetric(
  route: string,
  tabs: Pick<WorkspaceTabsState, 'tabs' | 'activeId'>,
  splitTab?: WorkspaceTab | null,
): void {
  const routeFeature = featureForRoute(route);
  const activeTab = tabs.activeId ? tabs.tabs.find((tab) => tab.id === tabs.activeId) ?? null : null;
  const primaryFeature = featureForTab(activeTab);
  const splitFeature = splitTab && splitTab.id !== activeTab?.id ? featureForTab(splitTab) : null;

  const lastRouteRef = useRef<Feature | null>(null);
  const lastPrimaryTabRef = useRef<Feature | null>(null);
  const lastSplitTabRef = useRef<Feature | null>(null);

  useEffect(() => {
    if (routeFeature === lastRouteRef.current) return;
    lastRouteRef.current = routeFeature;
    if (routeFeature) metrics.inc('exec_ui_feature_used_total', { feature: routeFeature });
  }, [routeFeature]);

  useEffect(() => {
    if (primaryFeature === lastPrimaryTabRef.current) return;
    lastPrimaryTabRef.current = primaryFeature;
    if (primaryFeature) metrics.inc('exec_ui_feature_used_total', { feature: primaryFeature });
  }, [primaryFeature]);

  useEffect(() => {
    if (splitFeature === lastSplitTabRef.current) return;
    lastSplitTabRef.current = splitFeature;
    if (splitFeature) metrics.inc('exec_ui_feature_used_total', { feature: splitFeature });
  }, [splitFeature]);
}
