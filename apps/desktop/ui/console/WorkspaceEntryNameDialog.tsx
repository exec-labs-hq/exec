import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useEffect, useRef, useState } from 'react';
import { Modal } from './modals/Modal.js';

export type WorkspaceEntryNameMode = 'file' | 'folder' | 'rename';

const COPY: Record<WorkspaceEntryNameMode, { title: string; label: string; placeholder: string }> = {
  file: { title: 'New File', label: 'File name', placeholder: 'untitled.ts' },
  folder: { title: 'New Folder', label: 'Folder name', placeholder: 'new-folder' },
  rename: { title: 'Rename', label: 'Name', placeholder: 'New name' },
};

export function WorkspaceEntryNameDialog({
  mode,
  initialName = '',
  busy,
  error,
  onClose,
  onSubmit,
}: {
  mode: WorkspaceEntryNameMode | null;
  initialName?: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (name: string) => void;
}): React.JSX.Element {
  const [name, setName] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(initialName);
  }, [initialName, mode]);

  useEffect(() => {
    if (!mode) return;
    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      if (mode === 'rename') inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode]);

  if (!mode) return <></>;
  const copy = COPY[mode];
  return (
    <Modal
      open
      width={400}
      density="compact"
      title={copy.title}
      busy={busy}
      onClose={onClose}
      onSubmit={() => onSubmit(name)}
      footer={
        <HStack hAlign="end" gap={2}>
          <Button label="Cancel" variant="secondary" size="sm" onClick={onClose} isDisabled={busy} />
          <Button
            type="submit"
            label={mode === 'rename' ? 'Rename' : 'Create'}
            variant="primary"
            size="sm"
            isLoading={busy}
            isDisabled={!name.trim()}
          />
        </HStack>
      }
    >
      <VStack gap={3}>
        {error && <p role="alert" className="rounded-sm border border-destructive/30 px-3 py-2 text-[12px] text-foreground">{error}</p>}
        <TextInput
          label={copy.label}
          ref={inputRef}
          value={name}
          onChange={setName}
          placeholder={copy.placeholder}
          size="sm"
          hasAutoFocus
          isRequired
        />
      </VStack>
    </Modal>
  );
}
