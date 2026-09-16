import { SettingsInput } from '../../primitives/public.js';

interface RoleDetailsProps {
  roleId: string;
  name: string;
  summary: string;
  onName: (value: string) => void;
  onSummary: (value: string) => void;
}

/** The identity fields for an editable worker role. */
export function RoleDetails({ roleId, name, summary, onName, onSummary }: RoleDetailsProps): React.JSX.Element {
  return (
    <>
      <label className="grid gap-1">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Name</span>
        <SettingsInput id={`role-name-${roleId}`} value={name} onChange={onName} />
      </label>
      <label className="grid gap-1">
        <span className="type-hint normal-case tracking-normal text-muted-foreground">Summary</span>
        <SettingsInput id={`role-summary-${roleId}`} value={summary} onChange={onSummary} />
      </label>
    </>
  );
}
