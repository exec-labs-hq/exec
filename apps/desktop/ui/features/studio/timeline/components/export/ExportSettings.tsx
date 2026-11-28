import { useId } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { ClockGlyph, FolderOpenGlyph } from '../../../../../components/icons/index.js';
import type { StudioExportEstimate, StudioExportQuality } from '../../../../../platform/tauri/studio/export.js';
import { formatExportEstimateLine, type ExportSizePreset } from '../../model/export-options.js';

export interface ExportSettingsPanel {
  readonly size: ExportSizePreset;
  readonly setSize: (size: ExportSizePreset) => void;
  readonly sizes: readonly { readonly value: ExportSizePreset; readonly label: string }[];
  readonly quality: StudioExportQuality;
  readonly setQuality: (quality: StudioExportQuality) => void;
  readonly customName: string;
  readonly setCustomName: (name: string) => void;
  readonly folder: string | null;
  readonly setFolder: (folder: string | null) => void;
  readonly chooseFolder: () => Promise<void>;
  readonly projectTitle: string;
  readonly estimate: StudioExportEstimate | null;
  readonly estimating: boolean;
  readonly agentBusy: boolean;
  readonly pendingClips: boolean;
  readonly exportWithoutPending: boolean;
  readonly setExportWithoutPending: (allow: boolean) => void;
  readonly canSubmit: boolean;
  readonly submitting: boolean;
  readonly canSaveProjectFolder: boolean;
  readonly savingProjectFolder: boolean;
  readonly saveProjectFolder: () => Promise<void>;
  readonly startExport: () => Promise<void>;
}

const SEGMENT_BASE = 'flex h-6 w-full items-center justify-center rounded-compact-control px-2 type-button transition-colors duration-(--duration-fast) peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:pointer-events-none peer-disabled:opacity-50';
const SEGMENT_ACTIVE = `${SEGMENT_BASE} border border-border-strong bg-card font-medium text-foreground shadow-inset-hairline`;
const SEGMENT_INACTIVE = `${SEGMENT_BASE} border border-transparent text-muted-foreground interactive-surface hover:text-foreground`;
const noticeClass = 'rounded-sm border border-border bg-muted/60 p-2 type-caption text-muted-foreground';

export function ExportSettings({ panel, forceEstimating }: {
  readonly panel: ExportSettingsPanel;
  readonly forceEstimating: boolean;
}) {
  const formId = useId();
  const folderName = panel.folder?.split('/').filter(Boolean).pop() ?? (panel.folder ? 'Custom' : 'Downloads');
  const draft = panel.quality === 'draft';
  const estimate = forceEstimating || panel.estimating
    ? 'Estimating...'
    : panel.estimate ? formatExportEstimateLine(panel.estimate) : 'Add clips to estimate export time.';

  return (
    <>
      <div className="quiet-scrollbar min-h-0 space-y-2 overflow-y-auto px-3.5 py-2.5">
        <fieldset className="space-y-1">
          <legend className="type-button font-semibold text-foreground">Quality</legend>
          <div className="flex h-7 items-center gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5">
            {(['standard', 'draft'] as const).map((quality) => {
              const active = panel.quality === quality;
              return (
                <label key={quality} className="group flex flex-1 cursor-pointer items-center">
                  <input
                    type="radio" name={`${formId}-quality`} className="peer sr-only" value={quality}
                    checked={active} onChange={() => panel.setQuality(quality)}
                  />
                  <span className={active ? SEGMENT_ACTIVE : SEGMENT_INACTIVE}>{quality === 'standard' ? 'Standard' : 'Draft - 720p'}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <fieldset disabled={draft} className="space-y-1">
          <legend className="type-button font-semibold text-foreground">Size</legend>
          <div className="flex h-7 items-center gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5">
            {panel.sizes.map((opt) => {
              const active = !draft && panel.size === opt.value;
              return (
                <label key={opt.value} className={`group flex flex-1 items-center ${draft ? 'cursor-default' : 'cursor-pointer'}`}>
                  <input
                    type="radio" name={`${formId}-size`} className="peer sr-only" value={opt.value}
                    checked={active} onChange={() => panel.setSize(opt.value)}
                  />
                  <span data-testid="export-size-option" className={active ? SEGMENT_ACTIVE : SEGMENT_INACTIVE}>{opt.label}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <div className="space-y-2 border-t border-border pt-2">
          <label className="block space-y-1">
            <span className="type-button font-semibold text-foreground">File name</span>
            <input
              type="text" aria-label="Export file name" value={panel.customName} onChange={(event) => panel.setCustomName(event.currentTarget.value)}
              placeholder={panel.projectTitle || 'video'}
              className="h-7 w-full rounded-sm border border-border bg-card px-2.5 type-caption text-foreground transition-colors duration-(--duration-fast) outline-none placeholder:text-muted-foreground hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <div className="flex min-h-9 items-center gap-2 rounded-sm border border-border bg-muted/50 px-2.5 py-1">
            <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
              <Icon icon={FolderOpenGlyph} size="xsm" color="inherit" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="type-micro text-muted-foreground">Save to</p>
              <p title={panel.folder ?? undefined} className="truncate type-button font-medium text-foreground">{folderName}</p>
            </div>
            {panel.folder && (
              <Button label="Use Downloads" variant="ghost" size="sm" onClick={() => panel.setFolder(null)} />
            )}
            <Button label="Choose..." variant="secondary" size="sm" data-testid="export-choose-folder" onClick={() => void panel.chooseFolder()} />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
          <div>
            <p className="type-button font-semibold text-foreground">Editable project</p>
            <p className="type-micro text-muted-foreground">Timeline, scene source, and media</p>
          </div>
          <Button
            label="Save project folder"
            variant="secondary"
            size="sm"
            isDisabled={!panel.canSaveProjectFolder}
            isLoading={panel.savingProjectFolder}
            onClick={() => void panel.saveProjectFolder()}
          />
        </div>
        {panel.agentBusy && <p role="status" className={noticeClass}>The agent is still editing the timeline.</p>}
        {!panel.agentBusy && panel.pendingClips && (
          panel.exportWithoutPending
            ? <p role="status" className={noticeClass}>Pending clips will appear as black gaps.</p>
            : (
              <div className={noticeClass}>
                <p>Some clips are still generating.</p>
                <Button
                  label="Export without pending clips"
                  variant="secondary"
                  size="sm"
                  className="mt-1.5"
                  data-testid="export-without-pending"
                  onClick={() => panel.setExportWithoutPending(true)}
                />
              </div>
            )
        )}
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-2.5 border-t border-border bg-muted/50 px-3.5 py-2.5">
        <div className="flex min-w-0 items-start gap-1.5 text-muted-foreground">
          <span aria-hidden="true" className="mt-0.5 flex shrink-0">
            <Icon icon={ClockGlyph} size="xsm" color="inherit" />
          </span>
          <p data-testid="export-estimate-line" className="min-w-0 type-micro tabular-nums">{estimate}</p>
        </div>
        <Button
          label="Export"
          variant="primary"
          size="sm"
          data-testid="export-submit"
          isDisabled={!panel.canSubmit}
          isLoading={panel.submitting}
          onClick={() => void panel.startExport()}
        />
      </footer>
    </>
  );
}
