import { IconAction } from '../../../components/IconAction.js';
import { BackGlyph } from '../../../components/icons/index.js';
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

export function OnboardingHeader({ account, onBack, backDisabled }: OnboardingHeaderProps): React.JSX.Element {
  return (
    <TopChromeRow as="header" unbordered className="items-center gap-3 pl-20 pr-3">
      {onBack && <IconAction label="Back" icon={BackGlyph} size="compact" disabled={backDisabled} onClick={onBack} />}
      <div className="ml-auto flex min-w-0 items-center gap-3">
        {account.email && <span className="hidden min-w-0 truncate type-caption text-muted-foreground sm:block">{account.email}</span>}
        <ProfileAvatar url={account.imageUrl} name={account.displayName} />
      </div>
    </TopChromeRow>
  );
}
