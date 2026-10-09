export interface DocumentPromptRequest {
  instruction: string;
  harnessId: string;
  modelId: string;
  modelLabel?: string;
  agentLabel: string;
  effort: string | null;
}

/** The workspace resolves paths and owns the operation; the composer sends intent. */
export interface DocumentPromptTarget {
  tabId: string;
  title: string;
  busy: boolean;
  /** Set while the request can be stopped; the composer offers Cancel for it. */
  onStop?: () => void;
  onSubmit: (request: DocumentPromptRequest) => Promise<void>;
}
