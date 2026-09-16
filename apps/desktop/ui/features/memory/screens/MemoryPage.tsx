import { MemoryBrowser } from '../components/MemoryBrowser.js';
import { MemoryHeader } from '../components/MemoryHeader.js';
import { MemoryFooter, MemoryStats } from '../components/MemoryStats.js';
import { MemoryUnavailableNotice } from '../components/MemoryUnavailableNotice.js';
import { useMemoryRuntime } from '../hooks/useMemoryRuntime.js';

/** Feature-owned Memory screen composition. */
export function MemoryPage(): React.JSX.Element {
  const runtime = useMemoryRuntime();

  return (
    <div className="grid h-full min-h-0 grid-rows-[auto_auto_1fr_auto] gap-4 p-5">
      <MemoryHeader runtime={runtime} />
      <MemoryUnavailableNotice status={runtime.status} />
      <MemoryStats hits={runtime.hits} stats={runtime.stats} />
      <MemoryBrowser runtime={runtime} />
      <MemoryFooter stats={runtime.stats} />
    </div>
  );
}
