import { HostError } from './errors';
import type { ProjectSession } from './session';

const READS = new Set([
  'project.close', 'sync.stateVector', 'viewport.report', 'selection.report', 'selection.read',
  'files.changed', 'media.missing', 'clipboard.copy', 'screenshot', 'export.png', 'export.code',
  'export.fig', 'preview.render', 'timeline.read', 'timeline.plan', 'timeline.verify',
]);

/** The Host enforces the captured native grant even when an internal command bypasses UI controls. */
export function requireSessionAccess(session: ProjectSession, operation: string): void {
  if (session.readOnly && !READS.has(operation))
    throw new HostError('read_only', 'This canvas is read only.');
}
