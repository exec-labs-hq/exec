/**
 * Shared icon glyphs for the hub/overlay windows — the ONE place UI feature
 * code pulls concrete icon components from lucide-react.
 * Why: Astryx is our icon system, but its <Icon> only resolves a fixed set of
 * *semantic* names (microphone, wrench, clock, …) from the theme's registry
 * (src/themes/neutral/icons.tsx). Sidebar destinations like Skills / Settings /
 * Profile have no semantic name, so — per the Astryx docs — we hand <Icon> an
 * SVG component instead: `<Icon icon={SettingsGlyph} />`. Parking every such
 * component here means feature files import Astryx's <Icon> plus a glyph from
 * this module and NEVER import lucide-react directly.
 * How it fits: lucide-react → this module → <Icon icon={Glyph}/> in Sidebar.
 */
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Boxes,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FileCode,
  Folder,
  FolderGit2,
  GitBranch,
  History,
  LayoutDashboard,
  ListTodo,
  Map,
  Mic,
  Minimize2,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareChartGantt,
  SquareTerminal,
  Target,
  Trash2,
  User,
  Waypoints,
  Zap,
} from 'lucide-react';
import type { IconType } from '@astryxdesign/core/Icon';

// lucide components are ComponentType<SVGProps<SVGSVGElement>> supersets, which
// is exactly what Astryx's <Icon> component-mode accepts (docs: `<Icon
// icon={HeartIcon} />`). The annotation pins that contract at the boundary.

/** Skills nav destination — "capabilities" reads as sparkles. */
export const SkillsGlyph: IconType = Sparkles;
/** Settings nav destination. */
export const SettingsGlyph: IconType = Settings;
/** Profile nav destination. */
export const ProfileGlyph: IconType = User;
/** "Collapse to pill" — shrink the hub back down to the floating pill. */
export const CollapseGlyph: IconType = Minimize2;
/** Memory nav destination — "remembered knowledge" reads as an open book. */
export const MemoryGlyph: IconType = BookOpen;
/** Memory page search field. */
export const SearchGlyph: IconType = Search;
/** Memory storage/status glyph. */
export const DatabaseGlyph: IconType = Database;
/** Local/encrypted status glyph. */
export const ShieldGlyph: IconType = ShieldCheck;
/** Pin action for important memories. */
export const PinGlyph: IconType = Pin;
/** Edit action for memory summaries. */
export const EditGlyph: IconType = Pencil;
/** Forget action for destructive memory removal. */
export const ForgetGlyph: IconType = Trash2;
/** Open source/provenance refs. */
export const OpenRefGlyph: IconType = ExternalLink;

// --- IDE workspace redesign glyphs (2026-07-15) ---------------------------------

/** Work mode — planning/overview surface (segmented switcher left half). */
export const WorkGlyph: IconType = SquareChartGantt;
/** Code mode — execution/artifact surface (segmented switcher right half). */
export const CodeGlyph: IconType = Code2;
/** "New" action at the top of the command-center rail. */
export const NewGlyph: IconType = Plus;
/** Projects section — grouped repositories/threads. */
export const ProjectsGlyph: IconType = FolderGit2;
/** Repositories section. */
export const RepoGlyph: IconType = GitBranch;
/** Voice Threads section — voice workspaces (not conversations). */
export const ThreadsGlyph: IconType = Waypoints;
/** Recent sessions section. */
export const RecentsGlyph: IconType = History;
/** Tasks artifact panel. */
export const TasksGlyph: IconType = ListTodo;
/** Tool-execution artifact panel. */
export const ToolGlyph: IconType = SquareTerminal;
/** Attachment control in the voice capsule. */
export const AttachGlyph: IconType = Paperclip;
/** Voice activation / mic button in the capsule. */
export const MicGlyph: IconType = Mic;
/** Repository selector in the capsule. */
export const CapsuleRepoGlyph: IconType = GitBranch;
/** Workspace selector in the capsule. */
export const WorkspaceGlyph: IconType = Boxes;
/** AI model selector in the capsule. */
export const ModelGlyph: IconType = Cpu;
/** Context selector in the capsule. */
export const ContextGlyph: IconType = Map;
/** Run / Create action in the capsule. */
export const RunGlyph: IconType = ArrowUp;
/** Reasoning-effort control in the capsule. */
export const ReasoningGlyph: IconType = SlidersHorizontal;
/** Fast/turbo hint in the capsule. */
export const FastGlyph: IconType = Zap;
/** Target/scope control in the capsule. */
export const TargetGlyph: IconType = Target;

// --- sidebar / right-panel glyphs -----------------------------------------------

/** "Search" row in the rail. */
export const SearchRowGlyph: IconType = Search;
/** "Workspaces" row in the rail (recent workspaces). */
export const WorkspacesRowGlyph: IconType = Clock;
/** Help control at the bottom of the rail. */
export const HelpGlyph: IconType = CircleHelp;
/** Right-panel toggle. */
export const PanelToggleGlyph: IconType = PanelRight;
/** Section expand/collapse chevrons. */
export const ChevronDownGlyph: IconType = ChevronDown;
export const ChevronRightGlyph: IconType = ChevronRight;
/** Folder + file glyphs for the file tree. */
export const FolderGlyph: IconType = Folder;
export const FileGlyph: IconType = FileCode;
/** Window back/forward navigation (top strip, after the traffic lights). */
export const BackGlyph: IconType = ArrowLeft;
export const ForwardGlyph: IconType = ArrowRight;
/** Left-sidebar open/close toggle (top strip). */
export const SidebarToggleGlyph: IconType = PanelLeft;
