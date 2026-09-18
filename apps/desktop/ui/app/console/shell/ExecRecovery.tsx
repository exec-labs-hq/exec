import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { HStack, VStack } from '@astryxdesign/core/Stack';
// Removed @astryxdesign/core/Text to avoid ref detachment setState loops

interface ExecRecoveryProps {
  state: 'recovering' | 'unavailable' | 'incompatible';
  message: string;
  onRetry: () => Promise<void>;
  onRestart: () => Promise<void>;
  onQuit: () => Promise<void>;
}

/** The application-level recovery actions after core-dependent work cannot run. */
export function ExecRecovery({ state, message, onRetry, onRestart, onQuit }: ExecRecoveryProps): React.JSX.Element {
  const recovering = state === 'recovering';
  const incompatible = state === 'incompatible';
  return (
    <Card maxWidth={400} padding={5}>
      <VStack gap={3} hAlign="center" vAlign="center">
        <VStack gap={1} hAlign="center">
          <h4 className="type-title text-foreground font-medium text-center">{recovering ? 'Reconnecting to Exec' : incompatible ? 'Update Exec to continue' : 'Exec needs a moment'}</h4>
          <p className="type-caption text-muted-foreground text-center">{message}</p>
        </VStack>
        {incompatible ? <Button label="Restart Exec" variant="primary" clickAction={onRestart} /> : !recovering && <HStack gap={2} hAlign="center"><Button label="Retry" variant="primary" clickAction={onRetry} /><Button label="Quit and reopen" variant="secondary" clickAction={onQuit} /></HStack>}
      </VStack>
    </Card>
  );
}
