import type { ArtifactPage as ArtifactPageSurface } from '../runtime/useArtifactPage.js';

/**
 * The hole the artifact's native page sits over. The page runs in its own sandboxed webview with
 * its own origin and storage, never in the Console's document. While app UI covers it, a still
 * image of the page is shown here instead (see `useNativePageFreeze`).
 */
export function ArtifactPage({ page }: { page: ArtifactPageSurface }): React.JSX.Element {
  return (
    <div ref={page.holeRef} className="relative min-h-0 w-full flex-1 border-t border-border bg-background">
      {page.freeze.snapshot && (
        <img
          src={page.freeze.snapshot}
          alt=""
          aria-hidden="true"
          draggable={false}
          onLoad={page.freeze.onSnapshotShown}
          onError={page.freeze.onSnapshotShown}
          className="pointer-events-none absolute inset-0 size-full select-none"
        />
      )}
    </div>
  );
}
