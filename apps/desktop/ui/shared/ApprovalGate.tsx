/**
 * Shared human-approval card used by both Exec Console and overlay.
 * It disables both choices before sending the single allowed response.
 */
import { useState, type JSX } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import type { ApprovalNeededPayload } from './events.js';
import { approve } from './ipc.js';

/** Render one gate; key by gate id so a new request resets answered state. */
export function ApprovalGate({ gate }: { gate: ApprovalNeededPayload }): JSX.Element {
  const [answered, setAnswered] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = (allow: boolean): void => {
    setAnswered(true);
    setError(null);
    void approve(gate.id, allow).catch((reason: unknown) => {
      setAnswered(false);
      setError(reason instanceof Error ? reason.message : 'The response could not be sent.');
    });
  };

  return (
    <HStack gap={2} align="center" className="hitl min-w-0">
      <Token
        label={gate.risk}
        className={
          'shrink-0 data-[risk=low]:text-success data-[risk=medium]:text-act ' +
          'data-[risk=high]:text-danger'
        }
        data-risk={gate.risk}
      />
      <Text type="body" maxLines={1} className="min-w-0 flex-1">
        {gate.description}
      </Text>
      {error && <Text type="body" role="alert" className="text-danger">{error}</Text>}
      <HStack gap={1.5} align="center">
        <Button label="Deny" variant="ghost" size="sm" isDisabled={answered} onClick={() => answer(false)} />
        <Button label="Allow" variant="primary" size="sm" isDisabled={answered} onClick={() => answer(true)} />
      </HStack>
    </HStack>
  );
}
