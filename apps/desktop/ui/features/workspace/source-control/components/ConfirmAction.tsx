import { useState } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { WarningGlyph } from '../../../../components/icons/index.js';
import { Action, CompactIconAction } from './SourceControlControls.js';

export interface ConfirmationProps {
  label: string;
  description: string;
  disabled: boolean;
  tone?: 'danger' | 'primary';
  onConfirm: () => Promise<boolean>;
  onCancel: () => void;
}

export function ActionConfirmation({
  label,
  description,
  disabled,
  tone = 'danger',
  onConfirm,
  onCancel,
}: ConfirmationProps): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label={`Confirm ${label}`}
      className="col-span-full my-1 flex w-full min-w-0 flex-col gap-2 rounded-compact-control border border-warning/30 bg-card p-2 shadow-inset-hairline"
    >
      <div className="flex items-start gap-1.5">
        <span className="mt-0.5 shrink-0 text-warning">
          <Icon icon={WarningGlyph} size="xsm" color="inherit" />
        </span>
        <p className="min-w-0 flex-1 text-xs leading-snug text-foreground">{description}</p>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Action disabled={disabled} onClick={onCancel} fullWidth>
          Cancel
        </Action>
        <Action
          variant={tone === 'primary' ? 'primary' : 'destructive'}
          disabled={disabled}
          onClick={() => void onConfirm()}
          fullWidth
        >{`Confirm ${label.toLowerCase()}`}</Action>
      </div>
    </div>
  );
}

/** A destructive or high-impact operation always names its concrete target before submission. */
export function ConfirmAction({
  label,
  description,
  disabled,
  tone = 'danger',
  icon,
  iconOnly = false,
  fullWidth = false,
  onConfirm,
}: {
  label: string;
  description: string;
  disabled: boolean;
  tone?: 'danger' | 'primary';
  icon?: IconType;
  iconOnly?: boolean;
  fullWidth?: boolean;
  onConfirm: () => Promise<boolean>;
}): React.JSX.Element {
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return (
      <ActionConfirmation
        label={label}
        description={description}
        disabled={disabled}
        tone={tone}
        onCancel={() => setConfirming(false)}
        onConfirm={async () => {
          const ok = await onConfirm();
          if (ok) setConfirming(false);
          return ok;
        }}
      />
    );
  }
  if (iconOnly && icon) {
    return (
      <CompactIconAction
        label={label}
        icon={icon}
        disabled={disabled}
        danger={tone === 'danger'}
        onClick={() => setConfirming(true)}
      />
    );
  }
  return (
    <Action
      disabled={disabled}
      variant={tone === 'primary' ? 'primary' : 'secondary'}
      danger={tone === 'danger'}
      icon={icon}
      fullWidth={fullWidth}
      onClick={() => setConfirming(true)}
    >
      {label}
    </Action>
  );
}
