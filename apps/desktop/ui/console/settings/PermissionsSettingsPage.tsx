/**
 * macOS permission health, as rows the user can act on.
 *
 * This section used to be a placeholder with three glyphs and no way forward.
 * The grant itself can only be flipped in System Settings, so the honest design
 * is a status the app observes plus a shortcut to the exact panel that owns it.
 *
 * An unobserved grant is reported as unknown, never as missing: claiming a denial
 * the system never reported would send the user to fix something that is fine.
 */
import { openPermission } from '../../shared/ipc.js';
import { CheckGlyph, OpenRefGlyph, ShieldGlyph } from '../../shared/icons.js';
import type { PermsChangedPayload } from '../../shared/events.js';
import {
  SettingsButton,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
} from './SettingsPrimitives.js';

type Grant = 'mic' | 'accessibility' | 'screen';

const GRANTS: ReadonlyArray<{ id: Grant; title: string; description: string }> = [
  { id: 'mic', title: 'Microphone', description: 'Needed before Exec can hear a spoken task.' },
  { id: 'accessibility', title: 'Accessibility', description: 'Needed for the global hotkey and window awareness.' },
  { id: 'screen', title: 'Screen Recording', description: 'Needed when a task asks about what is on screen.' },
];

/** `null` and `undefined` are both unknown: nothing has reported this grant yet. */
function statusFor(granted: boolean | null | undefined): { label: string; tone: 'success' | 'attention' | 'neutral' } {
  if (granted == null) return { label: 'Checking', tone: 'neutral' };
  return granted ? { label: 'Granted', tone: 'success' } : { label: 'Needs approval', tone: 'attention' };
}

export function PermissionsSettingsPage({ perms }: { perms: PermsChangedPayload | null }): React.JSX.Element {
  const value = (grant: Grant): boolean | null | undefined => {
    if (!perms) return undefined;
    return grant === 'mic' ? perms.mic : grant === 'accessibility' ? perms.accessibility : perms.screen;
  };

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Permissions"
        description="Exec asks macOS for these once. You approve them in System Settings, and this list confirms them live."
        icon={ShieldGlyph}
      />

      <SettingsGroup title="System access" labelledBy="permissions-system-heading">
        {GRANTS.map((grant) => {
          const status = statusFor(value(grant.id));
          return (
            <SettingsRow
              key={grant.id}
              title={grant.title}
              description={grant.description}
              control={(
                <>
                  <SettingsStatus
                    label={status.label}
                    tone={status.tone}
                    {...(status.tone === 'success' ? { icon: CheckGlyph } : {})}
                  />
                  <SettingsButton
                    label="Open"
                    icon={OpenRefGlyph}
                    ariaLabel={`Open ${grant.title} in System Settings`}
                    onClick={() => void openPermission(grant.id)}
                  />
                </>
              )}
            />
          );
        })}
      </SettingsGroup>
    </>
  );
}
