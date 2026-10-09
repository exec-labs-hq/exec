import { SettingsRow } from '../../settings/public.js';
import { noteLocation } from '../model/note-location.js';

function Value({ children }: { children: string }): React.JSX.Element {
  return <span className="max-w-[420px] break-all text-right font-mono type-caption text-foreground">{children}</span>;
}

/** Where the note lives, so an edit is never a surprise about which checkout it changes. */
export function MemoryLocationRows({ path }: { path: string | null | undefined }): React.JSX.Element | null {
  const location = noteLocation(path);
  if (!location) return null;
  return (
    <>
      {location.checkout && <SettingsRow title="Checkout" control={<Value>{location.checkout}</Value>} />}
      <SettingsRow title="File" control={<Value>{location.file}</Value>} />
    </>
  );
}
