import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import type { SshAuthMethod, SshConfigHostEntry } from '../../../entities/ssh-host/public.js';
import {
  SettingsField,
  SettingsInput,
  SettingsSegmented,
  SettingsSelect,
} from '../../settings/primitives/public.js';
import {
  formatSshEndpoint,
  parseHostEndpointInput,
  prefillFromSshConfigEntry,
  type SshHostEntryMode,
  type SshHostFormDraft,
} from '../model/validation.js';

export interface ConnectSshHostFieldsProps {
  draft: SshHostFormDraft;
  configHosts: readonly SshConfigHostEntry[];
  busy: boolean;
  onChange: (next: SshHostFormDraft) => void;
}

export function ConnectSshHostFields({
  draft,
  configHosts,
  busy,
  onChange,
}: ConnectSshHostFieldsProps): React.JSX.Element {
  const handleModeChange = (mode: SshHostEntryMode): void => {
    if (mode === draft.mode) return;
    if (mode === 'ssh_config') {
      const first = configHosts[0];
      if (first && !draft.sshConfigAlias) {
        onChange(prefillFromSshConfigEntry(first, draft));
        return;
      }
      onChange({ ...draft, mode: 'ssh_config', authMethod: 'ssh_config' });
      return;
    }
    onChange({
      ...draft,
      mode: 'manual',
      authMethod: draft.authMethod === 'ssh_config' ? 'agent' : draft.authMethod,
    });
  };

  const handleAliasSelect = (alias: string): void => {
    const matched = configHosts.find((entry) => entry.alias === alias);
    if (matched) {
      onChange(prefillFromSshConfigEntry(matched, draft));
      return;
    }
    onChange({ ...draft, sshConfigAlias: alias });
  };

  const handleAddressBlur = (): void => {
    const raw = draft.hostname.trim();
    if (!raw || raw.startsWith('-')) return;
    const parsed = parseHostEndpointInput(raw);
    if (
      parsed.hostname !== draft.hostname
      || (parsed.username && !draft.username.trim())
      || (parsed.port && draft.port.trim() === '22')
    ) {
      onChange({
        ...draft,
        hostname: parsed.hostname,
        username: draft.username.trim() || parsed.username || '',
        port: parsed.port && draft.port.trim() === '22' ? parsed.port : draft.port,
      });
    }
  };

  const previewHost = draft.hostname.trim();
  const previewPort = Number(draft.port.trim()) || 22;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SettingsSegmented
          value={draft.mode}
          onChange={handleModeChange}
          ariaLabel="SSH configuration source"
          options={[
            { value: 'manual', label: 'Manual details' },
            { value: 'ssh_config', label: 'Use SSH config alias' },
          ]}
        />
        {previewHost && !previewHost.startsWith('-') && (
          <span className="font-mono type-hint normal-case tracking-normal text-muted-foreground">
            {formatSshEndpoint(draft.username.trim(), previewHost, previewPort)}
          </span>
        )}
      </div>

      <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
        {draft.mode === 'ssh_config' && (
          <SettingsField
            id="ssh-host-alias"
            label="SSH config alias"
            hint="Prefills host address, SSH user, port, and identity file from ~/.ssh/config."
          >
            {configHosts.length > 0 ? (
              <div className="relative flex h-7 w-full items-center rounded-sm border border-border bg-card focus-within:border-border-strong">
                <select
                  id="ssh-host-alias"
                  value={draft.sshConfigAlias}
                  disabled={busy}
                  onChange={(event) => handleAliasSelect(event.target.value)}
                  className="h-full w-full min-w-0 appearance-none truncate rounded-sm bg-transparent pl-2 pr-7 type-caption text-foreground outline-none disabled:opacity-50"
                >
                  <option value="">Choose an alias from ~/.ssh/config</option>
                  {configHosts.map((entry) => (
                    <option key={entry.alias} value={entry.alias}>
                      {entry.alias} ({entry.username ? `${entry.username}@` : ''}{entry.hostname})
                    </option>
                  ))}
                </select>
                <span aria-hidden="true" className="pointer-events-none absolute right-2 text-muted-foreground">
                  <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
                </span>
              </div>
            ) : (
              <SettingsInput
                id="ssh-host-alias"
                mono
                value={draft.sshConfigAlias}
                onChange={(sshConfigAlias) => onChange({ ...draft, sshConfigAlias })}
                placeholder="dev-vm"
                disabled={busy}
              />
            )}
          </SettingsField>
        )}

        <SettingsField
          id="ssh-host-label"
          label="Display name"
          hint="Shown in Run on, Projects, Loops, and Settings."
        >
          <SettingsInput
            id="ssh-host-label"
            value={draft.label}
            onChange={(label) => onChange({ ...draft, label })}
            placeholder="Dev VM"
            disabled={busy}
          />
        </SettingsField>

        <SettingsField
          id="ssh-host-address"
          label="Host name or address"
          hint="DNS name, IP address, or compact user@host."
        >
          <SettingsInput
            id="ssh-host-address"
            mono
            value={draft.hostname}
            onChange={(hostname) => onChange({ ...draft, hostname })}
            onBlur={handleAddressBlur}
            placeholder="dev.example.net"
            disabled={busy}
          />
        </SettingsField>

        <div className="grid grid-cols-1 gap-0 sm:grid-cols-2">
          <SettingsField id="ssh-host-user" label="SSH user">
            <SettingsInput
              id="ssh-host-user"
              mono
              value={draft.username}
              onChange={(username) => onChange({ ...draft, username })}
              placeholder="ubuntu"
              disabled={busy}
            />
          </SettingsField>
          <SettingsField id="ssh-host-port" label="Port">
            <SettingsInput
              id="ssh-host-port"
              mono
              value={draft.port}
              onChange={(port) => onChange({ ...draft, port })}
              placeholder="22"
              disabled={busy}
            />
          </SettingsField>
        </div>

        {draft.mode === 'manual' && (
          <SettingsField id="ssh-host-auth" label="SSH authentication">
            <SettingsSelect
              ariaLabel="SSH authentication"
              value={draft.authMethod === 'ssh_config' ? 'agent' : draft.authMethod}
              disabled={busy}
              onChange={(value) => onChange({ ...draft, authMethod: value as SshAuthMethod })}
            >
              <option value="agent">Use SSH agent</option>
              <option value="identity_file">Identity file (~/.ssh/)</option>
            </SettingsSelect>
          </SettingsField>
        )}

        {(draft.authMethod === 'identity_file' || (draft.mode === 'ssh_config' && Boolean(draft.identityFile))) && (
          <SettingsField
            id="ssh-host-identity"
            label="Identity file"
            hint="Path to a private key inside ~/.ssh/ on this Mac."
          >
            <SettingsInput
              id="ssh-host-identity"
              mono
              value={draft.identityFile}
              onChange={(identityFile) => onChange({ ...draft, identityFile })}
              placeholder="~/.ssh/id_ed25519"
              disabled={busy}
            />
          </SettingsField>
        )}
      </div>
    </div>
  );
}
