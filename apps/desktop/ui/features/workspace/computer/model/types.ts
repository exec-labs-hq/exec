export type ComputerActionType = 'move' | 'click' | 'type' | 'scroll' | 'key';

export interface ComputerCursorState {
  x: number;
  y: number;
  active: boolean;
  action?: ComputerActionType;
  text?: string;
  key?: string;
  agentName?: string;
  lastActionTimestamp?: number;
}

export interface ComputerDisplayMetrics {
  displayWidth: number;
  displayHeight: number;
}

export const DEFAULT_DISPLAY_METRICS: ComputerDisplayMetrics = {
  displayWidth: 1920,
  displayHeight: 1080,
};
