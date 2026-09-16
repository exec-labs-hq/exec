import type { Repository } from '../../../entities/workspace/model/workspace.js';
import type { LoopsRoute } from './route.js';

/** Inputs supplied by the Console route shell to the feature-owned Loops root. */
export interface LoopsRootProps {
  route: LoopsRoute;
  projects: Repository[];
  /** The active workspace, for reading Loops that run on other people's Macs. */
  organizationId: string | null;
  /** Carried from Home, so its objective is not typed twice. */
  draftObjective?: string;
  draftProjectId?: string;
  /** Something Home could not carry across, said once when the form opens. */
  draftNotice?: string;
  onNavigate: (route: string) => void;
  onOpenThread: (threadId: string) => void;
}
