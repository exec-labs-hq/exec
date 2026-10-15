interface Ports {
  isLive: () => boolean;
  isPaused: () => boolean;
  settle: () => boolean;
  markUnsafe: () => void;
  fence: (retired: boolean) => void;
  disconnect: () => void;
  dispose: () => void;
  publish: () => void;
}

/** Fences input before releasing surface resources; only ordinary cleanup settles edits. */
export function createSessionRetirement(ports: Ports) {
  return {
    pause({ discard = false }: { discard?: boolean } = {}) {
      if (!ports.isLive() || ports.isPaused()) return;
      if (!discard && !ports.settle()) ports.markUnsafe();
      ports.fence(false);
      ports.disconnect();
      ports.publish();
    },
    retire() {
      if (!ports.isLive()) return;
      ports.fence(true);
      ports.disconnect();
      ports.dispose();
      ports.publish();
    },
  };
}
