import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Modal } from './Modal.js';

interface OpenGitHubModalProps {
  open: boolean;
  defaultLocation: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onClone: (url: string, location: string) => Promise<void>;
  onConnectGitHub: () => void;
}

function validRepositoryUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return ['https:', 'http:', 'ssh:'].includes(url.protocol) && url.pathname.split('/').filter(Boolean).length >= 2;
  } catch {
    return false;
  }
}

export function OpenGitHubModal({
  open,
  defaultLocation,
  onClose,
  onBrowse,
  onClone,
  onConnectGitHub,
}: OpenGitHubModalProps): React.JSX.Element {
  const [url, setUrl] = useState('');
  const [location, setLocation] = useState(defaultLocation);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open && !location) setLocation(defaultLocation);
  }, [defaultLocation, location, open]);

  const submit = async (): Promise<void> => {
    if (!validRepositoryUrl(url)) {
      setError('Enter a valid git repository URL.');
      return;
    }
    if (!location.trim()) {
      setError('Choose a clone location.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onClone(url.trim(), location.trim());
      setUrl('');
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Clone GitHub repo"
      subtitle="Clone a repository into a local folder and start a thread."
      onClose={onClose}
      onSubmit={() => void submit()}
      busy={busy}
      footer={
        <HStack gap={2} hAlign="end">
          <Button
            type="submit"
            label={busy ? 'Cloning…' : 'Clone repo'}
            variant="primary"
            isLoading={busy}
            isDisabled={!url.trim() || !location.trim()}
          >
            {busy ? 'Cloning…' : 'Clone repo  ⌘⏎'}
          </Button>
        </HStack>
      }
    >
      <VStack gap={4}>
        <TextInput
          label="Repository URL"
          value={url}
          onChange={(value) => {
            setUrl(value);
            setError(null);
          }}
          placeholder="https://github.com/user/repo.git"
          hasAutoFocus
          isRequired
          status={error ? { type: 'error', message: error } : undefined}
        />

        <section aria-labelledby="recent-repositories-label">
          <h3 id="recent-repositories-label" className="mb-2 text-[13px] font-medium text-foreground">Recent repos</h3>
          <div className="flex items-center gap-4 rounded-lg border border-border px-3.5 py-3">
            <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
              Connect GitHub to list your repositories.
            </p>
            <Button label="Connect GitHub" variant="secondary" size="sm" onClick={onConnectGitHub} />
          </div>
        </section>

        <HStack gap={2} vAlign="end">
          <div className="min-w-0 flex-1">
            <TextInput
              label="Location"
              value={location}
              onChange={(value) => setLocation(value)}
              placeholder="/Users/me/code"
              isRequired
            />
          </div>
          <Button
            label="Browse"
            variant="secondary"
            onClick={() => void onBrowse().then((value) => value && setLocation(value))}
          />
        </HStack>
      </VStack>
    </Modal>
  );
}
