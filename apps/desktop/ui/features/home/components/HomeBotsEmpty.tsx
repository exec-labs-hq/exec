import { Button } from '@astryxdesign/core/Button';
import { BotAvatar } from '../../../components/BotAvatar.js';
import './HomeBots.css';

/** The looks the first-run stage cycles through: five shapes, five colors, none repeated. */
const LOOKS = ['pill-teal', 'hex-coral', 'ears-violet', 'gem-amber', 'dome-mint'] as const;

/**
 * First-run Home: no bots yet. A small stage where one bot keeps changing shell while two
 * others hover beside it, with one clear way in. Decorative only, so it is hidden from
 * assistive technology; the text and the button carry the meaning.
 */
export function HomeBotsEmpty({ onCreate }: { onCreate?: () => void }): React.JSX.Element {
  return (
    <section aria-label="Your bots" className="mt-9 flex items-center gap-5 rounded-card border border-dashed border-border px-5 py-4">
      <div aria-hidden="true" className="relative flex h-12 w-24 shrink-0 items-center justify-center">
        <div className="home-bot-stage-glow absolute bottom-1 h-2.5 w-14 rounded-full bg-primary/20 blur-md" />
        <div className="home-bot-stage-float absolute left-0 top-5 opacity-60" style={{ '--float-delay': '-1.2s' } as React.CSSProperties}>
          <BotAvatar preset="squircle-slate" size="xs" />
        </div>
        <div className="home-bot-stage-float absolute right-0 top-3 opacity-60" style={{ '--float-delay': '-2.1s' } as React.CSSProperties}>
          <BotAvatar preset="tab-sky" size="xs" />
        </div>
        <div className="home-bot-stage-float relative size-7">
          {LOOKS.map((look, index) => (
            <div key={look} className="home-bot-stage-look absolute inset-0" style={{ '--look-index': index } as React.CSSProperties}>
              <BotAvatar preset={look} size="md" />
            </div>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <h2 className="m-0 text-[13.5px] font-medium tracking-[-0.01em] text-foreground">Meet your first bot</h2>
        <p className="m-0 mt-0.5 type-caption text-muted-foreground">Give it a name, a look and a job. It keeps working with you across every chat.</p>
      </div>
      {onCreate && <Button label="Create a bot" variant="secondary" size="sm" onClick={onCreate} />}
    </section>
  );
}
