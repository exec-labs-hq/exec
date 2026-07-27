import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';

interface ExecRecoveryProps {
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
export function ExecRecovery({ onRestart, onQuit }: ExecRecoveryProps): React.JSX.Element {
  return (
    <Card maxWidth={400} padding={5}>
      <VStack gap={3} hAlign="center" vAlign="center">
        <Icon icon="error" color="error" size="md" />
        <VStack gap={1} hAlign="center">
          <Heading level={4}>Exec needs to restart</Heading>
          <Text type="supporting" color="secondary">
            Restart Exec to continue. Your repositories and files are safe.
          </Text>
        </VStack>
        <HStack gap={2} hAlign="center">
          <Button label="Restart Exec" variant="primary" clickAction={onRestart} />
          <Button label="Quit Exec" variant="secondary" clickAction={onQuit} />
        </HStack>
      </VStack>
    </Card>
  );
}
