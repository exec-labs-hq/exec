import { AlertDialog } from '@astryxdesign/core/AlertDialog';

export interface QuitConfirmationProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onQuit: () => void;
}

/** Native close state stays in the shell hook; this leaf renders its recovery choice. */
export function QuitConfirmation({
  isOpen,
  onOpenChange,
  onQuit,
}: QuitConfirmationProps): React.JSX.Element {
  return (
    <AlertDialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      title="Quit Exec?"
      description="Are you sure you want to quit Exec? Any active tasks will be stopped."
      actionLabel="Quit"
      cancelLabel="Cancel"
      actionVariant="destructive"
      onAction={onQuit}
    />
  );
}
