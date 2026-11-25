import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';

/** What a person calls this project: the video editor's projects are videos, every other one is a canvas. */
export const projectNoun = (tab: Pick<CanvasWorkspaceTab, 'surface'>): 'video' | 'canvas' =>
  tab.surface === 'editor' ? 'video' : 'canvas';

/** Capitalised for the start of a sentence. */
export const projectLabel = (tab: Pick<CanvasWorkspaceTab, 'surface'>): 'Video' | 'Canvas' =>
  tab.surface === 'editor' ? 'Video' : 'Canvas';
