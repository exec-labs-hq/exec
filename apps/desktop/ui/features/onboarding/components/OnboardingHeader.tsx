import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ChevronLeftGlyph } from '../../../components/icons/index.js';
import { TopChromeRow } from '../../../components/layout/TopChromeRow.js';
import { ProfileAvatar } from '../../../components/ProfileAvatar.js';
import type { OnboardingAccount } from '../model/account.js';

export interface OnboardingHeaderProps {
  account: OnboardingAccount;
  /** Absent on the first step, where there is nothing to go back to. */
  onBack?: () => void;
  /** True while the final step is saving the bot, so navigation cannot race the save. */
  backDisabled?: boolean;
}

/** The window's top row: Back after the traffic lights, then who is signed in. It also drags the window. */
export function OnboardingHeader({ account, onBack, backDisabled }: OnboardingHeaderProps): React.JSX.Element {
  return (
    <TopChromeRow as="header" unbordered className="items-center gap-2 pl-[80px] pr-3">
      {onBack && (
        <Button
          label="Back"
          variant="ghost"
          size="sm"
          isDisabled={backDisabled}
          icon={<Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />}
          onClick={onBack}
        />
      )}
      <div className="ml-auto flex min-w-0 items-center gap-3">
        {account.email && <span className="hidden min-w-0 truncate type-caption text-muted-foreground sm:block">{account.email}</span>}
        <ProfileAvatar url={account.imageUrl} name={account.displayName} />
      </div>
    </TopChromeRow>
  );
}
