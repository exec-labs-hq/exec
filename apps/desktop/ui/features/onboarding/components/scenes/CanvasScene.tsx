import { Icon } from '@astryxdesign/core/Icon';

import { CrosshairGlyph, EditGlyph, SelectionGlyph, ShapeGlyph, TextModeGlyph } from '../../../../components/icons/index.js';
import { ThreadAssistantMessage, TranscriptItem } from '../../../conversations/transcript/scenes-public.js';
import { userMessage } from './ledger.js';
import { MiniApp } from './MiniApp.js';
import { SceneComposer } from './SceneComposer.js';
import { SceneWindow } from './SceneWindow.js';

const TOOLS = [SelectionGlyph, CrosshairGlyph, ShapeGlyph, EditGlyph, TextModeGlyph] as const;
const HANDLES = ['-left-[3px] -top-[3px]', '-right-[3px] -top-[3px]', '-bottom-[3px] -left-[3px]', '-bottom-[3px] -right-[3px]'] as const;
const DOTS = { backgroundImage: 'radial-gradient(var(--color-border) 1px, transparent 1px)', backgroundSize: '16px 16px' } as const;

/** A canvas mid-design: the chat on the left, a dotted floor with two frames, the tool bar and a teammate cursor. */
export function CanvasScene(): React.JSX.Element {
  return (
    <SceneWindow>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[38%] min-w-0 flex-col gap-3 border-r border-border p-3">
          <TranscriptItem item={userMessage('onboarding-canvas', 'Design a landing page for a coffee shop, desktop and mobile')} />
          <ThreadAssistantMessage content="Laid out both frames on the canvas. Say the word and I will try a darker version." />
          <div className="mt-auto"><SceneComposer text="" layout="docked" /></div>
        </div>
        <div className="relative min-w-0 flex-1 overflow-hidden bg-canvas-floor" style={DOTS}>
          <FrameBox label="Landing - Desktop" className="left-6 top-28" selected><MiniApp variant="desktop" width={370} /></FrameBox>
          <FrameBox label="Landing - Mobile" className="left-[418px] top-28"><MiniApp variant="mobile" width={124} /></FrameBox>
          <span className="pointer-events-none absolute left-[318px] top-[210px] flex items-start gap-1 text-agent">
            <Icon icon={SelectionGlyph} size="xsm" color="inherit" />
            <span className="mt-3 rounded-sm bg-agent px-1.5 py-0.5 type-micro font-medium text-primary-foreground">Atlas</span>
          </span>
          <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-0.5 rounded-card border border-border bg-canvas-panel p-1 shadow-canvas-panel">
            {TOOLS.map((tool, i) => (
              <span key={i} className={`flex size-7 items-center justify-center rounded-sm ${i === 0 ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}><Icon icon={tool} size="xsm" color="inherit" /></span>
            ))}
          </div>
          <span className="absolute bottom-4 right-4 rounded-sm border border-border bg-canvas-panel px-2 py-1 type-micro text-muted-foreground shadow-canvas-panel">64%</span>
        </div>
      </div>
    </SceneWindow>
  );
}

function FrameBox({ label, className, selected = false, children }: { label: string; className: string; selected?: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className={`absolute ${className}`}>
      <span className={`absolute -top-5 left-0 whitespace-nowrap type-micro ${selected ? 'text-canvas-selection' : 'text-canvas-frame-label'}`}>{label}</span>
      <div className={`overflow-hidden rounded-sm border shadow-canvas-panel ${selected ? 'border-canvas-selection' : 'border-border'}`}>{children}</div>
      {selected ? HANDLES.map((h) => <span key={h} className={`absolute size-1.5 rounded-compact-control border border-canvas-selection bg-background ${h}`} />) : null}
    </div>
  );
}
