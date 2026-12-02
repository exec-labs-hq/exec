import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { showErrorToast } from '../../../components/toast.js';
import { TOP_LAYER_EXEMPT_ATTRIBUTE } from '../../../components/top-layer.js';

export interface QuitConfirmationProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onQuit: () => void | Promise<void>;
}

/**
 * Mounts a body-level host that the onboarding dialog never marks inert. Closing the window must
 * work over any surface, and `inert` on an ancestor cannot be undone for a descendant.
 */
function useExemptHost(active: boolean): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      setHost(null);
      return undefined;
    }
    const element = document.createElement('div');
    element.setAttribute(TOP_LAYER_EXEMPT_ATTRIBUTE, 'true');
    document.body.append(element);
    setHost(element);
    return () => {
      element.remove();
      setHost(null);
    };
  }, [active]);
  return active ? host : null;
}

/** Native close state stays in the shell hook; this leaf renders its recovery choice. */
export function QuitConfirmation({
  isOpen,
  onOpenChange,
  onQuit,
}: QuitConfirmationProps): React.JSX.Element {
  const host = useExemptHost(isOpen);
  if (!isOpen || host === null) return <></>;
  return createPortal(
    <AlertDialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="Quit Exec?"
      description="Are you sure you want to quit Exec? Any active tasks will be stopped."
      actionLabel="Quit Exec"
      cancelLabel="Cancel"
      actionVariant="destructive"
      onAction={() => {
        try {
          void Promise.resolve(onQuit()).catch(() => {
            showErrorToast("Couldn't quit Exec. Try again.", 'app:quit');
          });
        } catch {
          showErrorToast("Couldn't quit Exec. Try again.", 'app:quit');
        }
      }}
    />,
    host,
  );
}
