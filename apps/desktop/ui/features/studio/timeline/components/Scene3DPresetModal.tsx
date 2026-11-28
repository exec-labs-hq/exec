import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { LayersGlyph, ShapeGlyph, WavesGlyph } from '../../../../components/icons/index.js';
import { Modal } from '../../../../components/Modal.js';
import { showErrorToast } from '../../../../components/toast.js';
import { studioMotion3dCreatePreset, studioMotion3dPresets } from '../../../../platform/tauri/studio/motion3d.js';
import { TRACK_TINT } from '../model/track-tint.js';

export type Scene3DPresetId = 'product-orbit' | 'cards-in-depth' | 'audio-pulse';

export interface Scene3DPresetOption {
  readonly id: Scene3DPresetId;
  readonly name: string;
  readonly summary: string;
  readonly durationMs: number;
}

export const DEFAULT_SCENE3D_PRESETS: readonly Scene3DPresetOption[] = [
  { id: 'product-orbit', name: 'Product orbit', summary: 'Studio three-point lit showcase with smooth camera orbit settling for a title lockup.', durationMs: 5000 },
  { id: 'cards-in-depth', name: 'Cards in depth', summary: 'Three layered surfaces fanning in Z-depth parallax before aligning flat.', durationMs: 4500 },
  { id: 'audio-pulse', name: 'Audio pulse', summary: 'Seeded instanced spheres orbiting a metallic core with soundtrack-reactive pulse.', durationMs: 5000 },
];

const PRESET_ICONS: Readonly<Record<Scene3DPresetId, IconType>> = { 'product-orbit': ShapeGlyph, 'cards-in-depth': LayersGlyph, 'audio-pulse': WavesGlyph };
const isScene3DPresetId = (v: string): v is Scene3DPresetId => v === 'product-orbit' || v === 'cards-in-depth' || v === 'audio-pulse';
const formatSeconds = (ms: number): string => { const s = Math.max(0.1, ms / 1000); return `${Number.isInteger(s) ? s.toFixed(0) : s.toFixed(1)}s`; };

export interface Scene3DPresetModalProps {
  readonly open: boolean;
  readonly projectId: string;
  readonly clientId: string;
  readonly playheadFrame: number;
  readonly onCreated: (clipId: string) => void;
  readonly onClose: () => void;
}

export function Scene3DPresetModal({
  open, projectId, clientId, playheadFrame, onCreated, onClose,
}: Scene3DPresetModalProps) {
  const [presets, setPresets] = useState<readonly Scene3DPresetOption[]>(DEFAULT_SCENE3D_PRESETS);
  const [selectedId, setSelectedId] = useState<Scene3DPresetId>('product-orbit');
  const [busy, setBusy] = useState(false);
  const epochRef = useRef(0);

  useEffect(() => {
    epochRef.current += 1;
    const epoch = epochRef.current;
    if (!open) { setBusy(false); return; }
    void studioMotion3dPresets({ project_id: projectId }).then((res) => {
      if (epochRef.current !== epoch || !Array.isArray(res?.presets)) return;
      const valid = res.presets.filter((item): item is Scene3DPresetOption =>
        Boolean(item) && isScene3DPresetId(item.id) && typeof item.name === 'string'
        && typeof item.summary === 'string' && typeof item.durationMs === 'number',
      );
      if (valid.length > 0) setPresets(valid);
    }).catch(() => {});
    return () => { epochRef.current += 1; };
  }, [open, projectId]);

  const handleGroupKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
    const index = Math.max(0, presets.findIndex((item) => item.id === selectedId));
    const nextIndex = (index + step + presets.length) % presets.length;
    const next = presets[nextIndex];
    if (!next) return;
    setSelectedId(next.id);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus();
  };

  const handleSubmit = async () => {
    if (busy) return;
    const epoch = epochRef.current;
    setBusy(true);
    try {
      const created = await studioMotion3dCreatePreset({ project_id: projectId, client_id: clientId, preset_id: selectedId, playhead_frame: Math.max(0, Math.round(playheadFrame)) });
      if (epochRef.current !== epoch) return;
      setBusy(false);
      onCreated(created.clipId);
      onClose();
    } catch {
      if (epochRef.current === epoch) setBusy(false);
      showErrorToast("Couldn't add the 3D scene. Try again.", 'motion3d:create-preset');
    }
  };

  return (
    <Modal open={open} title="Add 3D scene" subtitle="Choose a starting camera and depth scene at the playhead" purpose="form" width={520} busy={busy}
      onClose={onClose} onSubmit={() => { void handleSubmit(); }}
      footer={<><Button label="Cancel" variant="secondary" size="sm" onClick={onClose} isDisabled={busy} /><Button type="submit" label="Add 3D scene" variant="primary" size="sm" isLoading={busy} /></>}>
      <div role="radiogroup" aria-label="3D scene presets" onKeyDown={handleGroupKeys} className="flex flex-col gap-2">
        {presets.map((preset) => {
          const selected = preset.id === selectedId;
          return (
            <button key={preset.id} type="button" role="radio" aria-checked={selected} data-autofocus={selected ? 'true' : undefined}
              data-testid={`scene3d-preset-${preset.id}`} disabled={busy} onClick={() => setSelectedId(preset.id)}
              className={`flex w-full cursor-pointer items-start gap-3 rounded-card border p-3 text-left transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${selected ? 'border-primary bg-primary/10' : 'border-border bg-card/60 interactive-surface'}`}>
              <span aria-hidden className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-sm ${TRACK_TINT.tile}`}>
                <Icon icon={PRESET_ICONS[preset.id]} size="xsm" color="inherit" />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate type-caption font-semibold text-foreground">{preset.name}</span>
                  <span className="shrink-0 rounded-compact-control border border-border/60 bg-muted/50 px-1.5 py-0.5 type-micro tabular-nums text-muted-foreground">
                    {formatSeconds(preset.durationMs)}
                  </span>
                </span>
                <span className="type-hint normal-case tracking-normal text-muted-foreground">{preset.summary}</span>
              </span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
