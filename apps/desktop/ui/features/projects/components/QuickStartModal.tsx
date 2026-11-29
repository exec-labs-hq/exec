import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { TextInput } from '@astryxdesign/core/TextInput';

import { formatHostDisplayPath } from '../../../entities/ssh-host/public.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { RemoteFolderBrowserModal, RunOnSelector } from '../../hosts/public.js';
import {
  useQuickStartController,
  type UseQuickStartControllerOptions,
} from '../hooks/useQuickStartController.js';
import { ProgressModal } from './ProgressModal.js';
import { QuickStartRuntimePrompt, QuickStartTemplatePicker } from './QuickStartTemplateFields.js';

export type QuickStartModalProps = UseQuickStartControllerOptions;

export function QuickStartModal(props: QuickStartModalProps): React.JSX.Element {
  const { open, onClose } = props;
  const controller = useQuickStartController(props);
  const {
    hostId,
    isRemote,
    displayParent,
    setLocation: setParent,
    remoteBrowserOpen,
    setRemoteBrowserOpen,
    handleHostChange,
    hostOffline,
    name,
    setName,
    template,
    setTemplate,
    confirmCancel,
    setConfirmCancel,
    requiredRuntime,
    setRequiredRuntime,
    runtimeInstaller,
    transcript,
    active,
    visibleOperation,
    cancelling,
    activeError,
    dismissError,
    beginCreate,
    requestClose,
    cancelActive,
    handleBrowse,
    openInstallerPage,
    installRuntime,
  } = controller;

  return (
    <>
      {visibleOperation && (
        <ProgressModal
          open={open && active}
          operation={visibleOperation}
          onCancel={confirmCancel ? cancelActive : () => setConfirmCancel(true)}
          cancelling={cancelling}
          confirmCancel={confirmCancel}
          onDismissConfirm={() => setConfirmCancel(false)}
          cancelCopy="Exec will stop the setup tool and remove the incomplete folder. Nothing will continue in the background."
          transcript={transcript}
        />
      )}
      <Modal
        open={open && !active}
        title="Create Project"
        subtitle={isRemote ? 'Create a folder, Git repository, and first thread on the selected SSH host.' : 'Create a local folder, Git repository, and first thread.'}
        onClose={requestClose}
        onSubmit={() => void beginCreate()}
        footer={
          <HStack hAlign="end">
            <Button
              type="submit"
              label="Create"
              variant="primary"
              isDisabled={!name.trim() || !displayParent.trim() || hostOffline}
            >
              Create  ⌘⏎
            </Button>
          </HStack>
        }
      >
        <VStack gap={4}>
          {activeError && <ErrorNotice title={activeError} onDismiss={dismissError} />}
          {requiredRuntime && (
            <QuickStartRuntimePrompt
              requiredRuntime={requiredRuntime}
              runtimeInstaller={runtimeInstaller}
              isRemote={isRemote}
              onCancel={onClose}
              onOpenInstallerPage={openInstallerPage}
              onInstallRuntime={installRuntime}
            />
          )}
          <RunOnSelector
            value={hostId}
            onChange={(next) => {
              setRequiredRuntime(null);
              handleHostChange(next);
            }}
            allowConnectNew
            label="Run on"
          />
          <TextInput
            label="Repository name"
            value={name}
            onChange={(value) => setName(value.toLowerCase())}
            description={name.trim() ? `Creates folder and Git repository ${name.trim()}` : 'Creates a new folder and Git repository'}
            placeholder="my-app"
            hasAutoFocus
            isRequired
          />
          <HStack gap={2} vAlign="end">
            <div className="min-w-0 flex-1">
              <TextInput
                label="Parent folder"
                value={displayParent}
                onChange={setParent}
                placeholder={isRemote ? '/home/user/exec/repositories' : '/Users/me/exec/repositories'}
                description="You can choose another folder."
                isRequired
              />
            </div>
            <Button label="Browse" variant="secondary" onClick={handleBrowse} />
          </HStack>
          <QuickStartTemplatePicker
            template={template}
            onSelect={(next) => {
              setRequiredRuntime(null);
              setTemplate(next);
            }}
          />
        </VStack>
      </Modal>
      {isRemote && remoteBrowserOpen && (
        <RemoteFolderBrowserModal
          open={remoteBrowserOpen}
          hostId={hostId}
          initialPath={displayParent || undefined}
          title="Choose parent folder"
          onClose={() => setRemoteBrowserOpen(false)}
          onSelect={(picked) => {
            setParent(formatHostDisplayPath(picked));
            setRemoteBrowserOpen(false);
          }}
        />
      )}
    </>
  );
}
