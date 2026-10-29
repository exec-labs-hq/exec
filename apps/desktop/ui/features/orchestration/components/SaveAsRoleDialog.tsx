import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

import { Modal } from '../../../components/Modal.js';
import { orchestrationSaveAdhocAsRole } from '../api/roles.js';
import type { WorkerView } from '../model/contracts.js';

export interface SaveAsRoleDialogProps {
  worker: WorkerView | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Names the role an on-the-fly worker becomes. Its instructions, agent, model,
 * and access are the ones it ran with, frozen when it started. Saving twice
 * stores one role: the daemon remembers the request.
 */
export function SaveAsRoleDialog({ worker, onClose, onSaved }: SaveAsRoleDialogProps): React.JSX.Element | null {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!worker) return null;

  const close = (): void => {
    setName('');
    setFailed(false);
    onClose();
  };
  const save = async (): Promise<void> => {
    setSaving(true);
    setFailed(false);
    try {
      await orchestrationSaveAdhocAsRole({ workerId: worker.id, ...(name.trim() ? { name: name.trim() } : {}) });
      onSaved();
      close();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      title="Save as role"
      subtitle={`Reuse how "${worker.title}" was set up for future workers.`}
      onClose={close}
      onSubmit={() => void save()}
      footer={
        <HStack gap={2} hAlign="end">
          <Button label="Cancel" variant="secondary" onClick={close} />
          <Button type="submit" label="Save role" variant="primary" isLoading={saving} />
        </HStack>
      }
    >
      <TextInput
        label="Role name"
        value={name}
        onChange={setName}
        placeholder={worker.roleName}
        hasAutoFocus
        status={failed ? { type: 'error', message: 'The role could not be saved. Try again.' } : undefined}
      />
    </Modal>
  );
}
