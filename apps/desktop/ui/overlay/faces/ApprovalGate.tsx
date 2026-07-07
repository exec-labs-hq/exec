/**
 * ApprovalGate — the HITL card of the acting face (S7): risk chip +
 * description + Deny/Allow. The core is BLOCKED until approve() answers, and
 * it accepts exactly one answer per gate id — so both buttons self-disable on
 * the first click; a double-click must never answer twice.
 * How it fits: mounted by BOTH windows that can be the visible face when the
 * gate fires — the pill (<Pill/> stores agent:approval_needed → ActingFace)
 * and the hub (main.tsx #alerts; the core suppresses the pill while the hub
 * shows). Keyed by gate.id so a new gate resets the disabled state → this
 * card → approve(id, allow). Window-agnostic on purpose: it touches only
 * shared/ipc + shared/events. Styling: Tailwind utilities below travel with
 * the component into both pages (identical card in both — an improvement over
 * the old duplicated .hitl* css). Two per-window bits stay in css: the
 * Deny/Allow buttons (overlay's `button` skin vs hub's `#alerts button` skin
 * look deliberately different, so they carry no utilities here) and the
 * hub-only bottom margin (`#alerts .hitl` in hub.css keys on the `hitl`
 * class, which is why that name survives). `hitl-allow` survives for the
 * amber border rule in overlay.css — as an unlayered class it can beat the
 * unlayered `button` skin, which a @layer utility could not.
 */
import { useState, type JSX } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Text } from '@astryxdesign/core/Text';
import { Token } from '@astryxdesign/core/Token';
import type { ApprovalNeededPayload } from '../../shared/events.js';
import { approve } from '../../shared/ipc.js';

/** One gate card; mount keyed by gate.id — a fresh gate is a fresh card. */
export function ApprovalGate({ gate }: { gate: ApprovalNeededPayload }): JSX.Element {
  const [answered, setAnswered] = useState(false);
  const answer = (allow: boolean): void => {
    setAnswered(true); // disable BEFORE the invoke — the click may not repeat
    void approve(gate.id, allow);
  };

  return (
    <HStack gap={2} align="center" className="hitl min-w-0">
      {/* risk is a typed union ('low'|'medium'|'high') — safe as an attribute,
          and the data-[risk=…] variants below color the chip from it */}
      <Token
        label={gate.risk}
        className={
          'pill-risk-token ' +
          'data-[risk=low]:text-success data-[risk=medium]:text-accent-act ' +
          'data-[risk=high]:text-danger'
        }
        data-risk={gate.risk}
      />
      <Text type="body" maxLines={1} className="pill-approval-text">{gate.description}</Text>
      <HStack gap={1.5} align="center">
        <Button label="Deny" variant="ghost" size="sm" isDisabled={answered} onClick={() => answer(false)} />
        <Button label="Allow" variant="primary" size="sm" isDisabled={answered} onClick={() => answer(true)} />
      </HStack>
    </HStack>
  );
}
