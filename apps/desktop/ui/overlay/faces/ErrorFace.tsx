/**
 * ErrorFace — S8 'error': the pill becomes the error dialog. Message text is
 * quoted exactly (never paraphrased); when the payload carries a
 * fix_deeplink, an [Open Settings] button deep-links the hub's perms page.
 * Why: the payload arrives on the `error` event, which can precede
 * state:changed('error') — so <Pill/> stores it and passes it down; this face
 * only paints. Transient errors auto-dismiss on the CORE side (it returns to
 * idle and the state pump hides the pill) — no local timer, render only.
 * How it fits: <Pill err/> → this card; [Open Settings] → openHub('perms').
 */
import type { JSX } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack } from '@astryxdesign/core/HStack';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type { ErrorPayload, SessionState } from '../../shared/events.js';
import { openHub } from '../../shared/ipc.js';
import { Actions } from './Actions';

/** S8: exact error message + optional "Fix it" deep link into the hub. */
export function ErrorFace({
  state,
  sessionId,
  err,
}: {
  state: SessionState;
  sessionId: string | null;
  err: ErrorPayload | null;
}): JSX.Element {
  return (
    <VStack gap={2} justify="center" className="pill-face">
      <HStack gap={3} align="center" className="pill-main-row">
        <StatusDot variant="error" label="Error" isPulsing className="pill-status-dot" />
        <Heading level={3} maxLines={1} className="pill-primary">Needs attention</Heading>
        <Actions state={state} sessionId={sessionId} />
      </HStack>
      <HStack id="error-box" gap={2} align="center" className="pill-error-row">
        {/* message text in danger red — the whole pill IS the alert here */}
        <Text id="error-msg" type="body" maxLines={1} className="pill-message pill-message--error">
          {err?.message ?? ''}
        </Text>
        {err?.fix_deeplink && (
          <Button id="btn-fix" label="Open Settings" variant="secondary" size="sm" onClick={() => void openHub('perms')} />
        )}
      </HStack>
    </VStack>
  );
}
