import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';

interface ExecRecoveryProps {
  state: 'recovering' | 'unavailable' | 'incompatible';
  message: string;
  onRetry: () => Promise<void>;
  onRestart: () => Promise<void>;
  onQuit: () => Promise<void>;
}

/**
 * The only global runtime-failure surface in the Exec Console.
 *
 * This is deliberately not dismissible. Once bounded internal recovery is
 * exhausted, the runtime cannot safely serve core-dependent features. The two
 * actions have precise, user-facing meanings: relaunch Exec or leave Exec.
 */
export function ExecRecovery({ state, message, onRetry, onRestart, onQuit }: ExecRecoveryProps): React.JSX.Element {
  const recovering = state === 'recovering';
  const incompatible = state === 'incompatible';
  return (
    <Card maxWidth={400} padding={5}>
      <VStack gap={3} hAlign="center" vAlign="center">
        <VStack gap={1} hAlign="center">
          <Heading level={4}>
            {recovering ? 'Reconnecting to Exec' : incompatible ? 'Update Exec to continue' : 'Exec needs a moment'}
          </Heading>
          <Text type="supporting" color="secondary">
            {message}
          </Text>
        </VStack>
        {incompatible ? (
          <Button label="Restart Exec" variant="primary" clickAction={onRestart} />
        ) : !recovering && (
          <HStack gap={2} hAlign="center">
            <Button label="Retry" variant="primary" clickAction={onRetry} />
            <Button label="Quit and reopen" variant="secondary" clickAction={onQuit} />
          </HStack>
        )}
      </VStack>
    </Card>
  );
}
