import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { openWorkspacePathExternal, revealWorkspacePath } from '../../shared/ipc.js';
import type { FileMetadata } from '../workspace-model.js';

export function UnsupportedFileView({ metadata }: { metadata: FileMetadata }): React.JSX.Element {
  const binary = metadata.mode === 'binary';
  return (
    <div className="grid h-full place-items-center p-8">
      <VStack gap={4} width="min(520px, 100%)">
        <div>
          <h2 className="text-[15px] font-medium text-foreground">
            {binary ? 'Binary file' : 'This file is too large to open inside Exec.'}
          </h2>
          <p className="mt-1 text-[12px] text-muted-foreground">
            Exec did not load the complete file into memory.
          </p>
        </div>
        <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-2 border-y border-border py-3 text-[12px]">
          <dt className="text-muted-foreground">Size</dt><dd>{(metadata.size / 1024 / 1024).toFixed(1)} MiB</dd>
          <dt className="text-muted-foreground">Type</dt><dd>{binary ? 'Binary' : 'Text'}</dd>
          <dt className="text-muted-foreground">Modified</dt><dd>{new Date(metadata.modifiedAt).toLocaleString()}</dd>
          <dt className="text-muted-foreground">Path</dt><dd className="truncate" title={metadata.path}>{metadata.path}</dd>
        </dl>
        <HStack gap={2}>
          <Button label="Reveal in Finder" variant="secondary" onClick={() => void revealWorkspacePath(metadata.path)} />
          <Button label="Open externally" variant="primary" onClick={() => void openWorkspacePathExternal(metadata.path)} />
        </HStack>
      </VStack>
    </div>
  );
}
