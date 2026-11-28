import { HostError } from './errors';
import type { ProjectSession } from './session';

const READS = new Set([
  'project.close', 'sync.stateVector', 'viewport.report', 'selection.report', 'selection.read',
  'files.changed', 'media.missing', 'clipboard.copy', 'screenshot', 'export.png', 'export.code',
  'export.fig', 'preview.render', 'timeline.read', 'timeline.plan', 'timeline.verify',
  'drawing.retire', 'project.packageVideo', 'timeline.compile_capture', 'timeline.compile_look', 'timeline.still_begin', 'timeline.export_plan',
]);

/** The Host enforces the captured native grant even when an internal command bypasses UI controls. */
export function requireSessionAccess(session: ProjectSession, operation: string, readDrawing = false): void {
  if (session.readOnly && !READS.has(operation) && !(operation === 'tool.call' && readDrawing))
    throw new HostError('read_only', 'This canvas is read only.');
}
