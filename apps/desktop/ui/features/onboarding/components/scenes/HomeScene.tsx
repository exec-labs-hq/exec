import { HomePage } from '../../../home/public.js';
import { SceneComposer } from './SceneComposer.js';
import { SceneWindow } from './SceneWindow.js';

const noop = (): void => undefined;
const EMPTY_WORKSPACE = { version: 1, repositories: [], threads: [] };

/** The real Home screen, in a window with the real rail. */
export function HomeScene(): React.JSX.Element {
  return (
    <SceneWindow route="home">
      <div className="min-h-0 flex-1 overflow-hidden">
        <HomePage
          workspace={EMPTY_WORKSPACE}
          composer={<SceneComposer text="" layout="home" />}
          bots={null}
          onOpenRepository={noop}
          onOpenGitHub={noop}
          onStartFromScratch={noop}
          onOpenProfile={noop}
        />
      </div>
    </SceneWindow>
  );
}
