/**
 * Shared icon glyphs for the console/overlay windows — the ONE place UI feature
 * code pulls concrete icon components from lucide-react.
 * Why: Astryx is our icon system, but its <Icon> only resolves a fixed set of
 * *semantic* names (microphone, wrench, clock, …) from the prebuilt neutral
 * theme registry. Sidebar destinations like Skills / Settings /
 * Profile have no semantic name, so — per the Astryx docs — we hand <Icon> an
 * SVG component instead: `<Icon icon={SettingsGlyph} />`. Parking every such
 * component here means feature files import Astryx's <Icon> plus a glyph from
 * this module and NEVER import lucide-react directly.
 * How it fits: lucide-react → this module → <Icon icon={Glyph}/> in Sidebar.
 */
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AudioLines,
  BookOpen,
  Boxes,
  ChevronDown,
  ChevronRight,
  Check,
  CircleHelp,
  Clock,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FileCode,
  FilePlus2,
  Folder,
  FolderGit2,
  FolderPlus,
  Github,
  GitBranch,
  History,
  Keyboard,
  LayoutDashboard,
  ListTodo,
  Lock,
  Map,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Maximize2,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RotateCw,
  Search,
  Settings,
  Sun,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquareChartGantt,
  SquareTerminal,
  Target,
  Trash2,
  User,
  Users,
  Waypoints,
  X,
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
/** Theme toggle — shown while in dark mode (tap to go light). */
export const LightModeGlyph: IconType = Sun;
/** Theme toggle — shown while in light mode (tap to go dark). */
export const DarkModeGlyph: IconType = Moon;
/** Profile nav destination. */
export const ProfileGlyph: IconType = User;
/** Team and member administration. */
export const TeamGlyph: IconType = Users;
/** "Collapse to pill" — shrink the console back down to the floating pill. */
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

/** Work mode — planning/overview surface in the workspace picker. */
export const WorkGlyph: IconType = SquareChartGantt;
/** Code mode — execution/artifact surface in the workspace picker. */
export const CodeGlyph: IconType = Code2;
/** Selected option marker in compact pickers and menus. */
export const CheckGlyph: IconType = Check;
/** "New" action at the top of the command-center rail. */
export const NewGlyph: IconType = Plus;
/** Revalidate an existing local snapshot. */
export const RefreshGlyph: IconType = RotateCw;
/** Add/open a repository from the Repositories section. */
export const AddRepositoryGlyph: IconType = FolderPlus;
/** Repositories section - grouped repositories and threads. */
export const RepositoriesGlyph: IconType = FolderGit2;
/** Repositories section. */
export const RepoGlyph: IconType = GitBranch;
/** GitHub clone action glyph. */
export const GitHubGlyph: IconType = Github;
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
/** Mode toggle shown in the text composer — switch to the voice panel. */
export const VoiceModeGlyph: IconType = AudioLines;
/** Mode toggle shown in the voice panel — switch to the text composer.
 *  Distinct from the keyboard glyph, which adds context while speaking. */
export const TextModeGlyph: IconType = MessageSquare;
/** Saved coding conversations for the active worktree, in the right panel. */
export const ConversationsGlyph: IconType = History;
/** Standalone task conversation in the sidebar. */
export const TaskConversationGlyph: IconType = MessageSquare;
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
/** Detached voice-cluster controls. */
export const KeyboardGlyph: IconType = Keyboard;
export const LockGlyph: IconType = Lock;
export const MuteGlyph: IconType = MicOff;
export const EndGlyph: IconType = X;
export const ArchiveGlyph: IconType = Archive;
export const ScaffoldGlyph: IconType = FilePlus2;
/** Increase or restore the typed composer's bounded drafting area. */
export const ExpandComposerGlyph: IconType = Maximize2;
export const CollapseComposerGlyph: IconType = Minimize2;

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
