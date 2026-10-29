import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type {
  ArtifactListEntry,
  ArtifactOpenSnapshot,
  ArtifactVersionEntry,
} from '../../../platform/tauri/artifacts.js';

export type { ArtifactListEntry, ArtifactOpenSnapshot, ArtifactVersionEntry };

export interface ArtifactViewProps {
  tab: ArtifactWorkspaceTab;
  /** Fills the prompt box with starter text. */
  onCompose?: (prompt: string) => void;
  onOpenArtifact?: (slug: string, artifactId?: string, draft?: boolean) => Promise<string | null>;
  onRenameArtifact?: (tabId: string, title: string) => Promise<void>;
  onSaveDraft?: (tabId: string, title?: string) => Promise<unknown>;
  onDuplicate?: (tabId: string) => Promise<void>;
  onSelectVersion?: (tabId: string, versionId: string | null) => void;
  onRestoreVersion?: (tabId: string, versionId: string) => Promise<void>;
  /** Opens a web link followed inside the artifact, in Exec's browser. */
  onOpenLink?: (url: string) => void;
}

export interface ArtifactTabCommands {
  createArtifactTab: () => Promise<string | null>;
  openArtifactTab: (
    slug: string,
    expectedArtifactId?: string,
    draft?: boolean,
  ) => Promise<string | null>;
  renameArtifactTab: (tabId: string, title: string) => Promise<void>;
  /** `needs-name` saves nothing: the tab's title is now asking for a real name. */
  saveArtifactDraft: (tabId: string, title?: string) => Promise<'saved' | 'needs-name'>;
  /** Asks what to do with an unsaved artifact being closed; the caller removes the tab on `closed`. */
  closeArtifactDraft: (tabId: string) => Promise<'closed' | 'cancelled' | 'failed'>;
  duplicateArtifactTab: (tabId: string) => Promise<void>;
  selectArtifactVersion: (tabId: string, versionId: string | null) => void;
  restoreArtifactVersion: (tabId: string, versionId: string) => Promise<void>;
}
