import { PlaybackControls } from '../../../studio/starters-public.js';
import { ThreadAssistantMessage, TranscriptItem } from '../../../conversations/transcript/scenes-public.js';
import { userMessage } from './ledger.js';
import { MiniApp } from './MiniApp.js';
import { SceneComposer } from './SceneComposer.js';
import { SceneWindow } from './SceneWindow.js';
import { VideoTimeline } from './VideoTimeline.js';

const noop = (): void => undefined;

/** A video mid-edit: the chat, the player showing a dummy storefront, the real playback controls, and a timeline of clips. */
export function VideoScene(): React.JSX.Element {
  return (
    <SceneWindow>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-[34%] min-w-0 flex-col gap-3 border-r border-border p-3">
          <TranscriptItem item={userMessage('onboarding-video', 'Make a 15 second launch video for the storefront')} />
          <ThreadAssistantMessage content="Cut it into three scenes with a title and a soft track. Trim anything you like." />
          <div className="mt-auto"><SceneComposer text="" layout="docked" /></div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="relative flex min-h-0 flex-1 items-center justify-center bg-canvas-floor p-4">
            <div className="relative overflow-hidden rounded-sm border border-border shadow-canvas-panel">
              <MiniApp variant="video" width={400} />
              <span className="absolute bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-pill bg-background/85 px-3 py-1 type-caption font-semibold tracking-tight shadow-canvas-panel">Meet Ember</span>
            </div>
          </div>
          <div className="flex h-10 shrink-0 items-center justify-between border-t border-border px-3">
            <span className="font-mono type-micro text-foreground">00:04<span className="text-muted-foreground"> / 00:15</span></span>
            <PlaybackControls playing={false} onTogglePlay={noop} onStepFrames={noop} />
            <span className="w-14" />
          </div>
          <VideoTimeline />
        </div>
      </div>
    </SceneWindow>
  );
}
