import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import {
  ChevronDownGlyph,
  ChevronRightGlyph,
  DocumentGlyph,
  FileGlyph,
  FolderGlyph,
  FolderOpenGlyph,
} from '../../../../components/icons/index.js';
import { skillFileKind, type SkillTreeNode } from '../model/skill-files.js';

const ROW =
  'flex h-7 w-full min-w-0 items-center gap-1.5 rounded-sm pr-2 text-left text-[12.5px] outline-none ' +
  'transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring';

interface SkillFileTreeProps {
  nodes: readonly SkillTreeNode[];
  selectedPath: string;
  onSelect: (path: string) => void;
}

/** Collapsible file explorer for one skill. Folders start expanded. */
export function SkillFileTree({ nodes, selectedPath, onSelect }: SkillFileTreeProps): React.JSX.Element {
  return (
    <div role="tree" aria-label="Skill files" className="flex flex-col gap-px">
      {nodes.map((node) => <TreeNode key={node.path} node={node} depth={0} selectedPath={selectedPath} onSelect={onSelect} />)}
    </div>
  );
}

function TreeNode({ node, depth, selectedPath, onSelect }: { node: SkillTreeNode; depth: number } & Omit<SkillFileTreeProps, 'nodes'>): React.JSX.Element {
  const [open, setOpen] = useState(true);
  const indent = { paddingLeft: 8 + depth * 14 };
  if (node.type === 'file') {
    const selected = node.path === selectedPath;
    return (
      <button
        type="button"
        role="treeitem"
        aria-selected={selected}
        title={node.path}
        onClick={() => onSelect(node.path)}
        style={{ ...indent, paddingLeft: 8 + depth * 14 + 14 }}
        className={`${ROW} ${selected ? 'bg-accent text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground'}`}
      >
        <Icon icon={skillFileKind(node.path) === 'markdown' ? DocumentGlyph : FileGlyph} size="xsm" color="inherit" />
        <span className="truncate">{node.name}</span>
      </button>
    );
  }
  return (
    <div role="group">
      <button
        type="button"
        role="treeitem"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        style={indent}
        className={`${ROW} text-muted-foreground interactive-surface hover:text-foreground`}
      >
        <Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        <Icon icon={open ? FolderOpenGlyph : FolderGlyph} size="xsm" color="inherit" />
        <span className="truncate">{node.name}</span>
      </button>
      {open && node.children.map((child) => (
        <TreeNode key={child.path} node={child} depth={depth + 1} selectedPath={selectedPath} onSelect={onSelect} />
      ))}
    </div>
  );
}
