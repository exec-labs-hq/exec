import { BotAvatar } from '../../../components/BotAvatar.js';
import type { PersonalIdentity } from '../../../entities/harness/model/personal-appearance.js';

/** Local empty state. Greeting a new bot never sends a message or starts its coding agent. */
export function BotWelcome({ identity }: { identity: PersonalIdentity }): React.JSX.Element {
  return (
    <div className="my-auto flex flex-1 flex-col items-center justify-center gap-3 px-4 py-12 text-center">
      <BotAvatar preset={identity.appearance.preset} size="lg" />
      <div className="flex max-w-md flex-col gap-2">
        <h2 className="type-display text-foreground">Hi, I'm {identity.title}.</h2>
        {identity.description && <p className="whitespace-pre-wrap break-words type-caption text-muted-foreground">{identity.description}</p>}
        <p className="type-caption text-muted-foreground">How can I help you?</p>
      </div>
    </div>
  );
}
