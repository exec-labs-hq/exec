import { Icon } from '@astryxdesign/core/Icon';
import { useState } from 'react';

import { CheckGlyph, DocumentGlyph, KeyGlyph, MicGlyph, TextLayerGlyph } from '../../../../components/icons/index.js';
import { ModeToggle, type ModeToggleItem } from '../../../../components/ModeToggle.js';
import { WindowControls } from './SceneWindow.js';

type Example = 'microphone' | 'accessibility' | 'input_monitoring';

const DICTATED_LINE = 'Send the preview link to the team.';
const EXAMPLES = {
  microphone: {
    value: 'microphone', label: 'Microphone', glyph: MicGlyph, title: 'Speak a request',
    note: '“Remind me to check the docs build on Friday.”', detail: 'Microphone access lets Exec hear you during voice and dictation.',
  },
  accessibility: {
    value: 'accessibility', label: 'Accessibility', glyph: TextLayerGlyph, title: 'Dictate into Notes',
    note: null, detail: 'Accessibility lets Exec put your words directly into the app you’re using.',
  },
  input_monitoring: {
    value: 'input_monitoring', label: 'Input Monitoring', glyph: KeyGlyph, title: 'Notes stays in front',
    note: null, detail: 'Input Monitoring lets you use Exec’s talk shortcut while another app is focused.',
  },
} as const satisfies Record<Example, ModeToggleItem<Example> & { title: string; note: string | null; detail: string }>;
const MODES = Object.values(EXAMPLES);

export function PermissionsScene(): React.JSX.Element {
  const [mode, setMode] = useState<Example>('microphone');
  const example = EXAMPLES[mode];

  return (
    <div className="flex min-h-full flex-col px-5 py-5">
      <div className="mx-auto my-auto flex w-full max-w-[640px] flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Permission examples</span>
          <ModeToggle ariaLabel="Permission examples" value={mode} items={MODES} onChange={setMode} showLabels className="w-full max-w-[384px]" />
        </div>
        <section aria-label="Example note" className="overflow-hidden rounded-card border border-border-strong bg-card shadow-panel">
          <header className="grid h-9 grid-cols-[1fr_auto_1fr] items-center border-b border-border bg-background">
            <WindowControls active />
            <span className="inline-flex items-center gap-1.5 type-button text-muted-foreground">
              <Icon icon={DocumentGlyph} size="xsm" color="inherit" />
              Notes
            </span>
          </header>
          <div className="px-6 py-6 min-[1280px]:px-8">
            <p className="type-hint normal-case tracking-normal text-muted-foreground">Docs site</p>
            <h2 className="mt-1 type-display font-semibold tracking-tight text-foreground">Release handoff</h2>
            <p className="mt-2 type-caption text-muted-foreground">The docs refresh is ready for a final review before Friday’s release.</p>

            <h3 className="mt-6 type-caption font-medium text-foreground">Before publishing</h3>
            <ul className="mt-1 divide-rows border-y border-border">
              <li className="flex items-center gap-2 py-2 type-caption text-muted-foreground">
                <span className="text-success"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>
                <span><span className="sr-only">Done. </span>Review the updated getting-started guide</span>
              </li>
              <li className="flex items-center gap-2 py-2 type-caption text-foreground">
                <span aria-hidden="true" className="size-3 shrink-0 rounded-full border border-border-strong" />
                Check the preview on mobile
              </li>
            </ul>
            <p className="mt-4 type-hint normal-case tracking-normal text-muted-foreground">Handoff note</p>
            <p className="mt-1 min-h-9 type-caption text-foreground">
              {mode === 'accessibility'
                ? <span className="rounded-compact-control bg-primary/15 text-foreground">{DICTATED_LINE}</span>
                : 'Publish once the preview is approved.'}
            </p>
          </div>
          <div role="status" className="min-h-28 border-t border-border bg-background p-4">
            <div className="flex items-start gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/50 text-muted-foreground">
                <Icon icon={example.glyph} size="xsm" color="inherit" />
              </span>
              <div className="min-w-0">
                <p className="type-caption font-semibold text-foreground">{example.title}</p>
                <p className="mt-0.5 type-caption text-muted-foreground">{example.detail}</p>
                {example.note && <p className="mt-1.5 type-caption text-foreground">{example.note}</p>}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
