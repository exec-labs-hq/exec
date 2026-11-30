import { BotAvatar } from '../../../../components/BotAvatar.js';
import { HomePage } from '../../../home/public.js';
import { SceneComposer } from './SceneComposer.js';
import { SceneWindow } from './SceneWindow.js';

const noop = (): void => undefined;
const EMPTY_WORKSPACE = { version: 1, repositories: [], threads: [] };
const BOTS = [
  { title: 'Release notes', appearance: 'teal', agent: 'Codex' },
  { title: 'Design review', appearance: 'violet', agent: 'Claude Code' },
] as const;

function SampleBots(): React.JSX.Element {
  return (
    <div className="mt-9">
      <p className="type-caption font-medium text-foreground">Your bots</p>
      <ul className="mt-2 grid grid-cols-2 gap-3">
        {BOTS.map(({ title, appearance, agent }) => (
          <li key={title} className="flex min-w-0 items-center gap-2.5 px-2 py-1.5">
            <BotAvatar preset={appearance} size="md" lively={false} />
            <div className="min-w-0">
              <p className="truncate type-caption font-medium text-foreground">{title}</p>
              <p className="truncate type-hint normal-case tracking-normal text-muted-foreground">{agent}</p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The real Home screen, in a window with the real rail. */
export function HomeScene(): React.JSX.Element {
  return (
    <SceneWindow route="home">
      <div className="min-h-0 flex-1 overflow-hidden">
        <HomePage
          workspace={EMPTY_WORKSPACE}
          composer={<SceneComposer text="Draft release notes from my recent changes" layout="home" />}
          bots={<SampleBots />}
          onOpenRepository={noop}
          onOpenGitHub={noop}
          onStartFromScratch={noop}
          onOpenProfile={noop}
        />
      </div>
    </SceneWindow>
  );
}
