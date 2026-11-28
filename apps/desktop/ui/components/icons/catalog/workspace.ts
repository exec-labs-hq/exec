import { createElement, type SVGProps } from 'react';
import type { IconType } from '@astryxdesign/core/Icon';
import {
  Activity,
  AppWindow,
  Archive,
  ArrowLeftRight,
  ArrowUp,
  AudioLines,
  Bot,
  Boxes,
  CalendarClock,
  Captions,
  Check,
  Clapperboard,
  Clock,
  CloudCheck,
  Code2,
  Crosshair,
  Diamond,
  DiamondPlus,
  Download,
  DraftingCompass,
  FastForward,
  FileCode,
  FilePen,
  FilePlus2,
  FileText,
  FileVideo,
  Film,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Github,
  GitPullRequestCreate,
  Hand,
  History,
  House,
  Image,
  ImagePlus,
  Images,
  Keyboard,
  KeyRound,
  LaptopMinimal,
  Layers,
  LayoutGrid,
  Lightbulb,
  ListTodo,
  ListTree,
  Lock,
  Magnet,
  Map,
  Maximize2,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Monitor,
  MonitorPlay,
  MoreHorizontal,
  Music2,
  Orbit,
  PanelsTopLeft,
  Paperclip,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  ScanLine,
  Scissors,
  Shapes,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareChartGantt,
  SquareTerminal,
  Target,
  TextCursorInput,
  Type,
  Unlock,
  Volume2,
  VolumeX,
  WandSparkles,
  Waves,
  Waypoints,
  Webhook,
  X,
  Zap,
} from 'lucide-react';

export const WorkGlyph: IconType = SquareChartGantt;
export const CodeGlyph: IconType = Code2;
export const CheckGlyph: IconType = Check;
export const NewGlyph: IconType = Plus;
export const HomeGlyph: IconType = House;
export const RefreshGlyph: IconType = RotateCw;
export const AddRepositoryGlyph: IconType = FolderPlus;
export const RepositoriesGlyph: IconType = FolderGit2;
export const RepoGlyph: IconType = GitBranch;
export const CreatePullRequestGlyph: IconType = GitPullRequestCreate;
export const GitHubGlyph: IconType = Github;
export const ThreadsGlyph: IconType = Waypoints;
export const RecentsGlyph: IconType = History;
export const ClockGlyph: IconType = Clock;
export const ActivityGlyph: IconType = Activity;
export const TasksGlyph: IconType = ListTodo;
export const PlanGlyph: IconType = ListTodo;
export const LoopGlyph: IconType = Orbit;
export const ScheduleTriggerGlyph: IconType = CalendarClock;
export const EventTriggerGlyph: IconType = Webhook;
export const DescribeGlyph: IconType = WandSparkles;
export const TemplateGlyph: IconType = LayoutGrid;
/** A canvas: the tab icon and the New canvas row share this one glyph. */
export const CanvasGlyph: IconType = DraftingCompass;
/** The video editor: the tab icon and the New editor row share this one glyph. */
export const VideoEditorGlyph: IconType = Clapperboard;
/** A video preview tab. */
export const PreviewGlyph: IconType = Film;
export const HarnessGlyph: IconType = Bot;
export const AgentGlyph: IconType = Sparkles;
export const ToolGlyph: IconType = SquareTerminal;
export const AttachGlyph: IconType = Paperclip;
export const MicGlyph: IconType = Mic;
/** Baymax: pill head with two round eyes joined by a horizontal bridge. */
export const VoiceModeGlyph: IconType = (props: SVGProps<SVGSVGElement>) =>
  createElement(
    'svg',
    { viewBox: '0 0 24 24', fill: 'currentColor', ...props },
    createElement('path', {
      fillRule: 'evenodd',
      clipRule: 'evenodd',
      d: 'M9 4H15A8 8 0 0 1 15 20H9A8 8 0 0 1 9 4ZM9.9 11.3H14.1A2.5 2.5 0 1 1 14.1 12.7H9.9A2.5 2.5 0 1 1 9.9 11.3Z',
    }),
  );
export const TextModeGlyph: IconType = MessageSquare;
export const ConversationsGlyph: IconType = History;
export const TaskConversationGlyph: IconType = MessageSquare;
export const WorkspaceGlyph: IconType = Boxes;
export const ContextGlyph: IconType = Map;
export const RunGlyph: IconType = ArrowUp;
export const PlayGlyph: IconType = Play;
export const ReasoningGlyph: IconType = SlidersHorizontal;
export const FastGlyph: IconType = Zap;
export const TargetGlyph: IconType = Target;
export const KeyboardGlyph: IconType = Keyboard;
export const LockGlyph: IconType = Lock;
export const KeyGlyph: IconType = KeyRound;
export const MuteGlyph: IconType = MicOff;
export const EndGlyph: IconType = X;
export const MoreGlyph: IconType = MoreHorizontal;
export const ArchiveGlyph: IconType = Archive;
export const ScaffoldGlyph: IconType = FilePlus2;
export const ExpandComposerGlyph: IconType = Maximize2;
export const CollapseComposerGlyph: IconType = Minimize2;
export const RecoveryGlyph: IconType = Lightbulb;
export const FolderGlyph: IconType = Folder;
export const FolderOpenGlyph: IconType = FolderOpen;
export const FileGlyph: IconType = FileCode;
export const DocumentGlyph: IconType = FileText;
export const BrowserGlyph: IconType = AppWindow;
export const ComputerGlyph: IconType = Monitor;
export const TakeOverGlyph: IconType = Hand;
export const ImageFileGlyph: IconType = Image;
export const MusicGlyph: IconType = Music2;
export const SoundEffectGlyph: IconType = AudioLines;
export const CaptionsGlyph: IconType = Captions;
export const FastForwardGlyph: IconType = FastForward;
export const ImportGlyph: IconType = Download;
export const FeedbackGlyph: IconType = MessageSquarePlus;
export const LaptopGlyph: IconType = LaptopMinimal;
export const SaveGlyph: IconType = Save;
export const SavedGlyph: IconType = CloudCheck;
export const DraftGlyph: IconType = FilePen;
export const PauseGlyph: IconType = Pause;
export const PreviousFrameGlyph: IconType = SkipBack;
export const NextFrameGlyph: IconType = SkipForward;
export const SplitClipGlyph: IconType = Scissors;
export const SnapGlyph: IconType = Magnet;
export const RippleGlyph: IconType = ArrowLeftRight;
export const MotionGlyph: IconType = Shapes;
export const LayersGlyph: IconType = Layers;
export const VolumeGlyph: IconType = Volume2;
export const VolumeMutedGlyph: IconType = VolumeX;
export const UnlockGlyph: IconType = Unlock;
export const WavesGlyph: IconType = Waves;
export const SelectionGlyph: IconType = ScanLine;
export const TrackListGlyph: IconType = ListTree;
export const TuneGlyph: IconType = SlidersHorizontal;
export const CrosshairGlyph: IconType = Crosshair;
export const ReplaceSourceGlyph: IconType = RefreshCw;
export const ExportGlyph: IconType = Download;
export const VideoFileGlyph: IconType = FileVideo;
export const MediaLibraryGlyph: IconType = Images;
export const PreviewTabGlyph: IconType = MonitorPlay;
export const MinusGlyph: IconType = Minus;
export const ShapeGlyph: IconType = Square;
export const TextLayerGlyph: IconType = Type;
export const AddImageGlyph: IconType = ImagePlus;
export const SceneElementGlyph: IconType = PanelsTopLeft;
export const KeyframeGlyph: IconType = Diamond;
export const AddKeyframeGlyph: IconType = DiamondPlus;

/** A take with nowhere to go: no text field was focused. */
export const NoFieldGlyph: IconType = TextCursorInput;
