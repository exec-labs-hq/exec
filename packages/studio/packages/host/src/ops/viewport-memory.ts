export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface ViewportSnapshot {
  rect: ViewportRect;
  obstacles: readonly ViewportRect[];
}

/**
 * Session-only presentation memory (contracts 13.4): at most one last validated viewport
 * per existing page, at most 1,000. It survives client detach, is dropped with its page,
 * and is never a document field or a history entry. Reads and writes prune pages that no
 * longer exist, so a page removed by any route (edit, sync, reload) cannot leave a stale entry.
 */
export class ViewportMemory {
  static readonly MAX = 1000;
  private readonly pages = new Map<string, ViewportSnapshot>();

  remember(
    pageId: string,
    rect: ViewportRect,
    exists: (pageId: string) => boolean,
    obstacles: readonly ViewportRect[] = [],
  ) {
    this.prune(exists);
    this.pages.delete(pageId);
    this.pages.set(pageId, {
      rect: { ...rect },
      obstacles: obstacles.map((obstacle) => ({ ...obstacle })),
    });
    while (this.pages.size > ViewportMemory.MAX) {
      const oldest = this.pages.keys().next().value as string;
      this.pages.delete(oldest);
    }
  }

  recent(
    pageId: string,
    exists: (pageId: string) => boolean,
  ): ViewportRect | undefined {
    return this.snapshot(pageId, exists)?.rect;
  }

  snapshot(
    pageId: string,
    exists: (pageId: string) => boolean,
  ): ViewportSnapshot | undefined {
    if (!exists(pageId)) {
      this.pages.delete(pageId);
      return undefined;
    }
    const view = this.pages.get(pageId);
    return view && {
      rect: { ...view.rect },
      obstacles: view.obstacles.map((obstacle) => ({ ...obstacle })),
    };
  }

  forget(pageId: string) {
    this.pages.delete(pageId);
  }

  get size() {
    return this.pages.size;
  }

  /** Drops entries whose page no longer exists (edit, sync, undo, reload all end here). */
  prune(exists: (pageId: string) => boolean) {
    for (const pageId of [...this.pages.keys()])
      if (!exists(pageId)) this.pages.delete(pageId);
  }
}
