import { useId } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import { Modal } from '../../../../components/Modal.js';
import type { MotionImportPlan } from '../../../../platform/tauri/studio/motion-import.js';

export interface MotionImportReviewDialogProps {
  phase: 'inspecting' | 'review' | 'importing';
  plan: MotionImportPlan | null;
  onConfirm: () => void;
  onImportRendered?: (() => void) | undefined;
  onCancel: () => void;
}

function formatTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const tenths = Math.round(safe * 10);
  const minutes = Math.floor(tenths / 600);
  return `${minutes}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
}

function cleanText(text: string): string {
  return text.replace(new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`, 'g'), '-');
}

const noop = () => {};

function MetaPill({ label }: { label: string }) {
  return (
    <span className="inline-flex h-5 shrink-0 items-center rounded-pill border border-border bg-control px-2 tabular-nums type-hint text-muted-foreground">
      {label}
    </span>
  );
}

/** Preflight review modal for importing multi-scene HyperFrames motion projects. */
export function MotionImportReviewDialog({ phase, plan, onConfirm, onImportRendered, onCancel }: MotionImportReviewDialogProps) {
  const scenesHeading = useId();
  const soundtrackHeading = useId();
  const controlsHeading = useId();
  const notesHeading = useId();

  if (phase === 'inspecting' || !plan) {
    return (
      <Modal
        open
        title="Import motion project"
        onClose={phase === 'importing' ? noop : onCancel}
        busy={phase === 'importing'}
        width={560}
        footer={
          <div className="flex items-center justify-end gap-2">
            <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} isDisabled={phase === 'importing'} data-autofocus="true" />
          </div>
        }
      >
        <div className="flex items-center py-6">
          <LoadingIndicator label={phase === 'importing' ? 'Importing motion project...' : 'Checking motion project...'} labelClassName="type-caption text-muted-foreground" />
        </div>
      </Modal>
    );
  }

  const importing = phase === 'importing';
  const summary = `${plan.canvas.width} x ${plan.canvas.height} - ${plan.canvas.fps} fps - ${formatTime(plan.canvas.durationSeconds)}`;
  const hasControls = plan.controls.length > 0 || plan.unboundControls.length > 0;

  return (
    <Modal
      open
      title={cleanText(plan.title || 'Motion project')}
      subtitle={summary}
      onClose={importing ? noop : onCancel}
      onSubmit={onConfirm}
      busy={importing}
      width={560}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} isDisabled={importing} />
          <Button
            type="submit"
            label={importing ? 'Importing...' : 'Import project'}
            variant="primary"
            size="sm"
            isDisabled={importing}
            isLoading={importing}
            aria-busy={importing}
            data-autofocus="true"
          />
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {plan.placements.length > 0 && (
          <section aria-labelledby={scenesHeading} className="min-w-0">
            <h3 id={scenesHeading} className="mb-2 type-caption font-semibold text-foreground">
              {plan.placements.length === 1 ? 'Scene' : `Scenes (${plan.placements.length})`}
            </h3>
            <ol className="overflow-hidden rounded-card border border-border bg-card/60 divide-rows">
              {plan.placements.map((placement) => (
                <li key={placement.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 type-caption">
                  <div className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{cleanText(placement.name)}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {formatTime(placement.startSeconds)} - {formatTime(placement.startSeconds + placement.durationSeconds)}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {placement.kind === 'root_overlay' && <MetaPill label="Overlay" />}
                    {placement.sharedSource && <MetaPill label="Shared source" />}
                    {placement.beatsCount > 0 && (
                      <MetaPill label={placement.beatsCount === 1 ? '1 beat' : `${placement.beatsCount} beats`} />
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {plan.soundtracks.length > 0 && (
          <section aria-labelledby={soundtrackHeading} className="min-w-0">
            <h3 id={soundtrackHeading} className="mb-2 type-caption font-semibold text-foreground">Soundtrack</h3>
            <ul className="overflow-hidden rounded-card border border-border bg-card/60 divide-rows">
              {plan.soundtracks.map((track) => (
                <li key={track.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-3 py-2.5 type-caption">
                  <span className="min-w-0 break-words text-foreground">{track.path}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {formatTime(track.startSeconds)} - {formatTime(track.startSeconds + track.durationSeconds)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {hasControls && (
          <section aria-labelledby={controlsHeading} className="min-w-0">
            <h3 id={controlsHeading} className="mb-2 type-caption font-semibold text-foreground">Editable controls</h3>
            {plan.controls.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {plan.controls.map((control) => (
                  <span
                    key={control.key}
                    className="inline-flex h-5 shrink-0 items-center rounded-pill border border-border bg-control px-2 type-hint text-foreground"
                  >
                    {cleanText(control.label)}
                  </span>
                ))}
              </div>
            )}
            {plan.unboundControls.length > 0 && (
              <p className="mt-2 type-caption text-muted-foreground">
                Unbound: {plan.unboundControls.map((control) => cleanText(control.label)).join(', ')}
              </p>
            )}
          </section>
        )}

        {plan.warnings.length > 0 && (
          <section aria-labelledby={notesHeading} className="rounded-card border border-border bg-card/60 px-3 py-2.5">
            <h3 id={notesHeading} className="type-caption font-semibold text-foreground">Notes</h3>
            <ul className="mt-1.5 space-y-1 type-caption text-muted-foreground">
              {plan.warnings.map((warning, index) => (
                <li key={`${warning.code}:${index}`} className="break-words">{cleanText(warning.message)}</li>
              ))}
            </ul>
          </section>
        )}

        {plan.renderedFallback && (
          <div className="flex items-center justify-between gap-3 rounded-card border border-border bg-card/60 px-3 py-2.5">
            <p className="min-w-0 break-words type-caption text-muted-foreground">
              Rendered video clip available ({plan.renderedFallback.relativePath}) with baked animation.
            </p>
            {onImportRendered && (
              <Button label="Import as rendered clip" variant="secondary" size="sm" onClick={onImportRendered} isDisabled={importing} />
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
