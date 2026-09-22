import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import {
  directChildrenSummary,
  rollupLiveness,
  statusTone,
  treeLivenessLabel,
  type OrchestrationTreeNode,
} from '../model/tree.js';

export interface TreeRowProps {
  node: OrchestrationTreeNode;
  expanded?: boolean;
  hasChildren?: boolean;
  rollup?: boolean;
  density?: 'panel' | 'sidebar';
  onOpen?: () => void;
  onToggle?: () => void;
}

/** One dense node row shared by the tree panel and sidebar child expansion. */
export function TreeRow({
  node,
  expanded = false,
  hasChildren = node.children.length > 0,
  rollup = false,
  density = 'panel',
  onOpen,
  onToggle,
}: TreeRowProps): React.JSX.Element {
  const liveness = rollup || (hasChildren && !expanded) ? rollupLiveness(node) : node.worker.liveness;
  const headline = node.headline ?? (hasChildren ? directChildrenSummary(node.children) : null);
  const rowHeight = density === 'sidebar' ? 'h-6' : 'h-7';
  const indent = node.depth === 0 ? 'pl-0' : node.depth === 1 ? 'pl-3' : node.depth === 2 ? 'pl-6' : 'pl-9';

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if ((event.key === 'Enter' || event.key === ' ') && onOpen) {
      event.preventDefault();
      onOpen();
      return;
    }
    if (event.key === 'ArrowRight' && hasChildren && !expanded && onToggle) {
      event.preventDefault();
      onToggle();
      return;
    }
    if (event.key === 'ArrowLeft' && hasChildren && expanded && onToggle) {
      event.preventDefault();
      onToggle();
    }
  };

  return (
    <div
      role="treeitem"
      aria-level={node.depth + 1}
      {...(hasChildren ? { 'aria-expanded': expanded } : {})}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      className={`${rowHeight} group/tree-row flex w-full min-w-0 items-center gap-1.5 pr-2 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-accent/20 focus-visible:bg-accent/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 ${indent}`}
    >
      {hasChildren ? (
        <button
          type="button"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${node.worker.title}`}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            onToggle?.();
          }}
          className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent/20 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </button>
      ) : <span aria-hidden="true" className="size-5 shrink-0" />}
      <span className="min-w-0 flex-1 truncate type-caption text-foreground">{node.worker.title}</span>
      <span className={`shrink-0 type-hint normal-case tracking-normal ${toneText(statusTone(liveness))}`}>{treeLivenessLabel(liveness)}</span>
      {headline && <span className="min-w-0 max-w-28 truncate type-hint normal-case tracking-normal text-muted-foreground">{headline}</span>}
    </div>
  );
}

function toneText(tone: ReturnType<typeof statusTone>): string {
  switch (tone) {
    case 'warning': return 'text-warning';
    case 'danger': return 'text-danger';
    case 'success': return 'text-success';
    case 'primary': return 'text-primary';
    case 'muted': return 'text-muted-foreground';
  }
}
