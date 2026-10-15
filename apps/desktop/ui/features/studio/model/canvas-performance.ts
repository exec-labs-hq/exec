import type { SessionOpeningStages } from './session-opening.js';

/** Numeric-only diagnostic reports; no project, account, document text or hash values. */
export type PerformanceMode = 'pan' | 'zoom';
export type PerformanceFixture = 'nodes' | 'images';
export interface PerformanceViewport { panX: number; panY: number; zoom: number }
export interface PerformanceScene {
  fixture: PerformanceFixture | null;
  nodes: number;
  imageNodes: number;
  distinctHashes: number;
  loadedHashes: number;
  decodedHashes: number;
  cssWidth: number;
  cssHeight: number;
  backingWidth: number;
  backingHeight: number;
  dpr: number;
  viewport: PerformanceViewport;
}
export interface FirstFlushReport {
  startedMs: number;
  presentedMs: number;
  elapsedMs: number;
  cachePrimedInWindow: boolean;
  renderVersion: number;
  sceneVersion: number;
  scene: PerformanceScene;
}
export interface PerformanceSample {
  mode: PerformanceMode;
  outcome: 'complete' | 'cancelled' | 'retired' | 'watchdog' | 'sample_limit' | 'scene_changed';
  startedMs: number;
  endedMs: number;
  elapsedMs: number;
  presentations: number;
  stimulusFrames: number;
  fps: number;
  passes: boolean;
  timestampsMs: readonly number[];
  intervalsMs: readonly number[];
  p95IntervalMs: number | null;
  initial: PerformanceScene;
  final: PerformanceScene;
}
export interface PerformanceReport {
  schema: 1;
  build: 'debug' | 'instrumented-release';
  metric: 'canvaskit-flush-submission';
  openingPhases?: { canvasKitReadyMs: number | null; sessionReadyMs: number | null };
  sessionStages?: SessionOpeningStages;
  firstFlush: FirstFlushReport | null;
  currentScene: PerformanceScene | null;
  samples: readonly PerformanceSample[];
}
export interface PerformanceSnapshot {
  state: 'idle' | 'sampling' | 'complete' | 'refused' | 'retired';
  refusal: 'fixture' | 'media' | 'surface' | 'capacity' | null;
  report: PerformanceReport;
}
export interface PerformanceTarget {
  identity(): { pageId: string; sceneVersion: number };
  scene(): PerformanceScene;
  move(mode: PerformanceMode, elapsedMs: number, starting: PerformanceViewport): void;
  restore(starting: PerformanceViewport): void;
}
export interface PerformanceClock {
  now(): number;
  frame(callback: () => void): number;
  cancelFrame(id: number): void;
  timer(callback: () => void, ms: number): number;
  cancelTimer(id: number): void;
}
