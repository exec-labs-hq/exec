import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ExecPromptBoxProps } from '../model.js';

export interface ExecPromptBoxController {
  autoFocus: boolean;
  canSend: boolean;
  compact: boolean;
  filteredRepositories: readonly { id: string; name: string }[];
  hasPrompt: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  isSubmitDisabled: boolean;
  modeLabel: string;
  onCreateRepository?: () => void;
  onRepositoryChange?: (repositoryId: string | null) => void;
  placeholder: string;
  repositoryOptions: readonly { id: string; name: string }[];
  repositoryPickerOpen: boolean;
  repositorySearch: string;
  selectedRepository: { id: string; name: string } | null;
  selectedRepositoryId: string | null;
  setRepositoryPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setRepositorySearch: React.Dispatch<React.SetStateAction<string>>;
  setText: (next: string) => void;
  showRepositorySelector: boolean;
  showSubmitButton: boolean;
  submit: (event?: FormEvent) => Promise<void>;
  submitLabel: string;
  text: string;
}

/** Owns controlled text, prompt submission, input sizing, and repository picker state. */
export function useExecPromptBoxController({
  placeholder = 'Type / for quick access',
  modeLabel = 'Think',
  submitLabel = 'Send',
  layout = 'home',
  autoFocus = false,
  value,
  defaultValue = '',
  onTextChange,
  preserveOnSubmit = false,
  showSubmitButton = false,
  isSubmitDisabled = false,
  onSubmitBlocked,
  repositoryOptions = [],
  selectedRepositoryId = null,
  onRepositoryChange,
  onCreateRepository,
  onSubmit,
}: ExecPromptBoxProps): ExecPromptBoxController {
  const controlled = value !== undefined;
  const [internalText, setInternalText] = useState(defaultValue);
  const text = controlled ? value : internalText;
  const setText = (next: string): void => {
    if (!controlled) setInternalText(next);
    onTextChange?.(next);
  };
  const [submitting, setSubmitting] = useState(false);
  const [repositoryPickerOpen, setRepositoryPickerOpen] = useState(false);
  const [repositorySearch, setRepositorySearch] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const compact = layout === 'home';

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = '0px';
    const min = compact ? 34 : 38;
    const cap = compact ? 96 : Math.min(180, window.innerHeight * 0.25);
    input.style.height = `${Math.max(min, Math.min(input.scrollHeight, cap))}px`;
    input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden';
  }, [compact, text]);

  const submit = async (event?: FormEvent): Promise<void> => {
    event?.preventDefault();
    const submittedText = text.trim();
    if (!submittedText || submitting) return;
    if (isSubmitDisabled) {
      onSubmitBlocked?.();
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(submittedText);
      if (!preserveOnSubmit) setText('');
    } finally {
      setSubmitting(false);
      inputRef.current?.focus();
    }
  };

  const hasPrompt = !!text.trim() && !submitting;
  const selectedRepository = repositoryOptions.find((repository) => repository.id === selectedRepositoryId) ?? null;
  const filteredRepositories = repositoryOptions.filter((repository) =>
    repository.name.toLowerCase().includes(repositorySearch.trim().toLowerCase()),
  );

  return {
    autoFocus,
    canSend: hasPrompt && !isSubmitDisabled,
    compact,
    filteredRepositories,
    hasPrompt,
    inputRef,
    isSubmitDisabled,
    modeLabel,
    onCreateRepository,
    onRepositoryChange,
    placeholder,
    repositoryOptions,
    repositoryPickerOpen,
    repositorySearch,
    selectedRepository,
    selectedRepositoryId,
    setRepositoryPickerOpen,
    setRepositorySearch,
    setText,
    showRepositorySelector: compact && !!onRepositoryChange,
    showSubmitButton,
    submit,
    submitLabel,
    text,
  };
}
