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
  Bell,
  Archive,
  ArrowLeft,
  Bold,
  Bot,
  Braces,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  ListOrdered,
  ListChecks,
  List,
  Quote,
  Redo2,
  Square,
  Strikethrough,
  Table,
  Undo2,
  ArrowRight,
  ArrowUp,
  AudioLines,
  BookOpen,
  Boxes,
  CalendarClock,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Check,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  ChartNoAxesCombined,
  Clock,
  Code2,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FastForward,
  FileCode,
  FileText,
  Image,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderGit2,
  FolderPlus,
  Globe2,
  Github,
  GitBranch,
  GitPullRequestCreate,
  History,
  Info,
  Keyboard,
  LayoutDashboard,
  Lightbulb,
  ListTodo,
  Lock,
  Map,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MoreHorizontal,
  Maximize2,
  LayoutGrid,
  Moon,
  Orbit,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Plus,
  RotateCcw,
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
  WandSparkles,
  Waypoints,
  Webhook,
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
/** The inbox: everything that happened while somebody was not looking. */
export const NotificationGlyph: IconType = Bell;
/** Global and project usage reporting. */
export const UsageGlyph: IconType = ChartNoAxesCombined;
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
/** Copy a file reference or path into the system clipboard. */
export const CopyGlyph: IconType = Copy;
/** Open source/provenance refs. */
export const OpenRefGlyph: IconType = ExternalLink;
/* Plan priority levels are drawn as a bar ladder in
   `console/cadence/plan-glyphs.tsx`: the lucide `signal-*` family draws only
   the lit bar, which read as a half-loaded icon at card size. */
/** The familiar alert silhouette, for review blockers. */
export const PriorityUrgentGlyph: IconType = CircleAlert;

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
/** Create pull request action glyph. */
export const CreatePullRequestGlyph: IconType = GitPullRequestCreate;
/** GitHub clone action glyph. */
export const GitHubGlyph: IconType = Github;
/** Voice Threads section — voice workspaces (not conversations). */
export const ThreadsGlyph: IconType = Waypoints;
/** Recent sessions section. */
export const RecentsGlyph: IconType = History;
/** Tasks artifact panel. */
export const TasksGlyph: IconType = ListTodo;
/** Plans destination, shared by the sidebar and workspace panel. */
export const PlanGlyph: IconType = ListTodo;
/**
 * Loops destination: work that repeats, on a schedule or on request.
 *
 * An orbit, not the two-arrow repeat mark. That mark is the one every media
 * player uses for repeat-playback, and in this rail it sat two rows away from
 * `RotateCw`, so the destination read as a second refresh control.
 */
export const LoopGlyph: IconType = Orbit;
/**
 * The three ways a Loop can start, each with its own mark.
 *
 * A person has to be able to tell a Loop that waits for them from one that
 * keeps its own clock, at a glance and in a list. One shared glyph for all
 * three would make the trigger invisible, which is the single most important
 * fact about a Loop.
 */
export const GoalTriggerGlyph: IconType = Target;
export const ScheduleTriggerGlyph: IconType = CalendarClock;
export const EventTriggerGlyph: IconType = Webhook;
/** Start a Loop from a sentence. */
export const DescribeGlyph: IconType = WandSparkles;
/** Start a Loop from a preset. */
export const TemplateGlyph: IconType = LayoutGrid;
/** Neutral fallback when a configured coding harness has no known vendor mark. */
export const HarnessGlyph: IconType = Bot;
/** Coding agents selector in the workspace creation menu. */
export const AgentGlyph: IconType = Sparkles;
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
/** Additional compact actions that do not fit in the current toolbar width. */
export const MoreGlyph: IconType = MoreHorizontal;
export const ArchiveGlyph: IconType = Archive;
export const ScaffoldGlyph: IconType = FilePlus2;
/** Increase or restore the typed composer's bounded drafting area. */
export const ExpandComposerGlyph: IconType = Maximize2;
export const CollapseComposerGlyph: IconType = Minimize2;
/** A calm, decorative cue for a recoverable local panel state. */
export const RecoveryGlyph: IconType = Lightbulb;

// --- sidebar / right-panel glyphs -----------------------------------------------

/** "Search" row in the rail. */
export const SearchRowGlyph: IconType = Search;
/** "Workspaces" row in the rail (recent workspaces). */
export const WorkspacesRowGlyph: IconType = Clock;
/** Help control at the bottom of the rail. */
export const HelpGlyph: IconType = CircleHelp;
/** Details about the surface you are on, revealed on demand. */
export const InfoGlyph: IconType = Info;
/** Right-panel toggle. */
export const PanelToggleGlyph: IconType = PanelRight;
/** Section expand/collapse chevrons. */
export const ChevronDownGlyph: IconType = ChevronDown;
export const ChevronRightGlyph: IconType = ChevronRight;
/** Step backwards in a compact pager, such as the schedule month preview. */
export const ChevronLeftGlyph: IconType = ChevronLeft;
/** Folder + file glyphs for the file tree. */
export const FolderGlyph: IconType = Folder;
/** A Project whose workspaces are expanded. Paired with FolderGlyph so the
 *  disclosure state is legible from the icon as well as the chevron. */
export const FolderOpenGlyph: IconType = FolderOpen;
export const FileGlyph: IconType = FileCode;
/** Attachment chips: a quiet monochrome glyph for the kind of file attached. */
export const DocumentGlyph: IconType = FileText;
/** A browser workspace tab. */
export const BrowserGlyph: IconType = Globe2;
export const ImageFileGlyph: IconType = Image;
/** Window back/forward navigation (top strip, after the traffic lights). */
export const BackGlyph: IconType = ArrowLeft;
export const ForwardGlyph: IconType = ArrowRight;
/** Advance a confirmed plan into its implementation workspace. */
export const FastForwardGlyph: IconType = FastForward;
/** Left-sidebar open/close toggle (top strip). */
export const SidebarToggleGlyph: IconType = PanelLeft;

// --- plan detail surface glyphs (2026-08-27) ------------------------------------

/** Document toolbar: inline marks, block prefixes, and history. */
export const BoldGlyph: IconType = Bold;
export const ItalicGlyph: IconType = Italic;
export const StrikethroughGlyph: IconType = Strikethrough;
export const InlineCodeGlyph: IconType = Braces;
export const Heading1Glyph: IconType = Heading1;
export const Heading2Glyph: IconType = Heading2;
export const Heading3Glyph: IconType = Heading3;
export const BulletListGlyph: IconType = List;
export const OrderedListGlyph: IconType = ListOrdered;
export const TaskListGlyph: IconType = ListChecks;
export const LinkGlyph: IconType = Link2;
export const QuoteGlyph: IconType = Quote;
export const TableGlyph: IconType = Table;
export const UndoGlyph: IconType = Undo2;
export const RedoGlyph: IconType = Redo2;

/** Composer: the two modes, and the send/stop pair. */
export const CommentModeGlyph: IconType = MessageSquare;
export const BrainstormModeGlyph: IconType = WandSparkles;
export const SendGlyph: IconType = ArrowUp;
export const StopGlyph: IconType = Square;

/**
 * Plan comment threads: jump to the anchored text, resolve a thread, reopen it.
 * Handing a thread to an agent is a text action, not an icon: it opens the
 * composer, so it reads as a sentence rather than a glyph.
 */
export const JumpToAnchorGlyph: IconType = ExternalLink;
export const ResolveThreadGlyph: IconType = CircleCheck;
export const ReopenThreadGlyph: IconType = RotateCcw;

/** Plan rail: who authored a mark. */
export const HumanMarkGlyph: IconType = User;
export const AgentMarkGlyph: IconType = Bot;
/** AI review action - a compact action mark rather than an agent avatar. */
export const AiReviewGlyph: IconType = WandSparkles;
/** Opening the AI review of a worktree's saved changes. */
export const ReviewGlyph: IconType = Eye;
/** Document mode switch: eye open goes to Preview, eye closed leaves it. */
export const EyeOpenGlyph: IconType = Eye;
export const EyeClosedGlyph: IconType = EyeOff;
/** Artifacts library, reached from the plan header. */
export const ArtifactsGlyph: IconType = Archive;
/** Dismiss the composer's anchor chip. */
export const XGlyph: IconType = X;
