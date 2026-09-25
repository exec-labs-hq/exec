import React from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { TakeOverGlyph, UndoGlyph } from '../../../../components/icons/index.js';

interface TakeOverHoverButtonProps {
  onTakeOver: () => void;
  onReturnToSandbox: () => void;
  takenOver?: boolean;
}

/** One floating control: take over on hover, or hand control back while taken over. */
export function TakeOverHoverButton({
  onTakeOver,
  onReturnToSandbox,
  takenOver = false,
}: TakeOverHoverButtonProps): React.JSX.Element {
  return (
    <div
      className={`absolute top-3 right-3 z-20 transition-opacity duration-(--duration-fast) ${
        takenOver
          ? 'opacity-100'
          : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100'
      }`}
    >
      {takenOver ? (
        <Button
          label="Return to sandbox"
          variant="secondary"
          size="sm"
          elevation="med"
          icon={<Icon icon={UndoGlyph} size="xsm" color="inherit" />}
          onClick={onReturnToSandbox}
        />
      ) : (
        <Button
          label="Take over"
          variant="secondary"
          size="sm"
          elevation="med"
          icon={<Icon icon={TakeOverGlyph} size="xsm" color="inherit" />}
          onClick={onTakeOver}
        />
      )}
    </div>
  );
}
