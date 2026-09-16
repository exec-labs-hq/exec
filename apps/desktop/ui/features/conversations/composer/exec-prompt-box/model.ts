export interface ExecPromptRepositoryOption {
  id: string;
  name: string;
}

export interface ExecPromptBoxProps {
  placeholder?: string;
  modeLabel?: string;
  submitLabel?: string;
  layout?: 'home' | 'docked';
  autoFocus?: boolean;
  /** Controlled prompt text. Pair with `onTextChange`. */
  value?: string;
  /** Initial text for the uncontrolled case. */
  defaultValue?: string;
  onTextChange?: (text: string) => void;
  /** Keep the text after a successful submit, such as a multi-step flow. */
  preserveOnSubmit?: boolean;
  /** Render an inline submit button inside the compact toolbar. */
  showSubmitButton?: boolean;
  /** Block submission even when text is present, such as a missing repository. */
  isSubmitDisabled?: boolean;
  /** Explain why a blocked submission cannot continue. */
  onSubmitBlocked?: () => void;
  repositoryOptions?: ExecPromptRepositoryOption[];
  selectedRepositoryId?: string | null;
  onRepositoryChange?: (repositoryId: string | null) => void;
  onCreateRepository?: () => void;
  onSubmit: (text: string) => void | Promise<void>;
}
