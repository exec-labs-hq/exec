import { ContextToken } from '../../../components/ContextToken.js';

/** Where a notification came from, as a quiet grey token. */
export function NotificationSourceToken({ label }: { label: string }): React.JSX.Element {
  return <span className="shrink-0"><ContextToken kind="Source" label={label} /></span>;
}
