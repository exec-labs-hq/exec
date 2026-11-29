import { useEffect, useState } from 'react';

import {
  checkScaffoldRequirements,
  startInstallScaffoldRequirement,
} from '../../../platform/tauri/projects/starts.js';
import { openExternalUrl } from '../../../platform/tauri/window.js';
import type { ScaffoldTemplate } from '../../../entities/workspace/model/scaffold.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { formatHostDisplayPath, isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { errorMessage, type OperationSnapshot } from '../../../platform/tauri/operations.js';
import { showErrorToast } from '../../../components/toast.js';
import { useManagedOperation } from './use-managed-operation.js';
import { useHostDefaultLocation } from './useHostDefaultLocation.js';
import { isCancelledReason, toHostTargetPath } from '../model/ssh-project.js';

export interface UseQuickStartControllerOptions {
  open: boolean;
  defaultParent: string;
  initialHostId?: string;
  onClose: () => void;
  onBrowse: () => Promise<string | null>;
  onStartCreate: (
    name: string,
    parent: string,
    template: ScaffoldTemplate,
    hostId?: string,
  ) => Promise<OperationSnapshot<Repository>>;
  onCompleted: (repository: Repository) => Promise<void>;
  completionOperation?: OperationSnapshot | null;
  onCancelCompletion?: () => Promise<void>;
}

export function useQuickStartController({
  open,
  defaultParent,
  initialHostId,
  onClose,
  onBrowse,
  onStartCreate,
  onCompleted,
  completionOperation,
  onCancelCompletion,
}: UseQuickStartControllerOptions) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<ScaffoldTemplate>('empty');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [completionError, setCompletionError] = useState<string | null>(null);
  const [requiredRuntime, setRequiredRuntime] = useState<'node' | 'python' | null>(null);
  const [runtimeInstaller, setRuntimeInstaller] = useState<'homebrew' | 'winget' | null>(null);
  const [transcript, setTranscript] = useState<string[]>([]);

  const hostLocation = useHostDefaultLocation({ open, initialHostId, localDefault: defaultParent });
  const { hostId, location: parent, setLocation: setParent } = hostLocation;
  const isRemote = isRemoteHostId(hostId);
  const displayParent = formatHostDisplayPath(parent);

  const operation = useManagedOperation<Repository>((terminal) => {
    if (terminal.state === 'succeeded' && terminal.result) {
      setName('');
      setTemplate('empty');
      setFinalizing(true);
      setCompletionError(null);
      void onCompleted(terminal.result)
        .then(onClose)
        .catch((reason: unknown) => {
          if (isCancelledReason(reason)) onClose();
          else setCompletionError(errorMessage(reason, 'Could not create the repository. Please try again.'));
        })
        .finally(() => setFinalizing(false));
    } else if (terminal.state === 'cancelled') {
      onClose();
    } else {
      setCompletionError(errorMessage(terminal.terminalError, 'Could not create the repository. Please try again.'));
    }
  });

  const beginCreate = async (): Promise<void> => {
    setCompletionError(null);
    try {
      const requirements = isRemote
        ? await checkScaffoldRequirements(template, hostId)
        : await checkScaffoldRequirements(template);
      const missing = template === 'nextjs' && !requirements.nodeAvailable
        ? 'node'
        : template === 'fastapi' && !requirements.pythonAvailable
          ? 'python'
          : null;
      if (missing) {
        setRequiredRuntime(missing);
        setRuntimeInstaller(requirements.installer);
        return;
      }
      const targetParent = toHostTargetPath(hostId, displayParent);
      await operation.start(() =>
        isRemote
          ? onStartCreate(name.trim(), targetParent, template, hostId)
          : onStartCreate(name.trim(), targetParent, template),
      );
    } catch (reason) {
      setCompletionError(errorMessage(reason, 'Could not check repository requirements.'));
    }
  };

  const installOperation = useManagedOperation<unknown>((terminal) => {
    if (terminal.state === 'succeeded') {
      setRequiredRuntime(null);
      void beginCreate();
    } else if (terminal.state !== 'cancelled') {
      setCompletionError(errorMessage(terminal.terminalError, 'Could not install the required runtime.'));
    }
  });

  useEffect(() => {
    if (!open) {
      setConfirmCancel(false);
      setCompletionError(null);
      setRequiredRuntime(null);
      setRuntimeInstaller(null);
      setTranscript([]);
      operation.reset();
      installOperation.reset();
    }
  }, [open, operation.reset, installOperation.reset]);

  const active = operation.isActive || installOperation.isActive || finalizing;
  const visibleOperation = completionOperation ?? installOperation.snapshot ?? operation.snapshot;

  useEffect(() => {
    const message = visibleOperation?.message;
    if (!message) return;
    setTranscript((current) => (current.at(-1) === message ? current : [...current, message].slice(-24)));
  }, [visibleOperation?.message]);

  const requestClose = (): void => {
    if (operation.isActive || finalizing) setConfirmCancel(true);
    else onClose();
  };
  const cancelActive = (): void => {
    if (finalizing && onCancelCompletion) void onCancelCompletion();
    else if (installOperation.isActive) void installOperation.cancel();
    else void operation.cancel();
  };
  const handleBrowse = (): void => {
    if (isRemote) {
      hostLocation.setRemoteBrowserOpen(true);
      return;
    }
    void onBrowse()
      .then((value) => value && setParent(value))
      .catch(() => {
        showErrorToast("Couldn't open folder picker. Try again.", 'project:picker');
      });
  };
  const openInstallerPage = (runtime: 'node' | 'python'): void => {
    const installerUrl = runtime === 'node' ? 'https://nodejs.org/en/download' : 'https://www.python.org/downloads/';
    void openExternalUrl(installerUrl).catch(() => {
      showErrorToast("Couldn't open installer page. Try again.", 'project:installer-url');
    });
  };

  return {
    ...hostLocation,
    isRemote,
    displayParent,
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
    cancelling: visibleOperation?.state === 'cancelling',
    activeError: completionError ?? operation.startError ?? installOperation.startError,
    dismissError: () => {
      setCompletionError(null);
      operation.reset();
      installOperation.reset();
    },
    beginCreate,
    requestClose,
    cancelActive,
    handleBrowse,
    openInstallerPage,
    installRuntime: (rt: 'node' | 'python', installer: 'homebrew' | 'winget') =>
      void installOperation.start(() => startInstallScaffoldRequirement(rt, installer)),
  };
}
