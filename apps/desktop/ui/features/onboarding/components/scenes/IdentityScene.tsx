import { useRef } from 'react';

import { BotAvatar } from '../../../../components/BotAvatar.js';
import { appearanceLook } from '../../../../entities/harness/model/personal-appearance.js';
import { CLIP_OFFSET, useSwingingCard } from '../../runtime/useSwingingCard.js';

/** What the card says. Everything on it is the person's own: nothing here is placeholder art. */
export interface CardIdentity {
  name: string;
  line: string;
  appearance: string;
  /** Any stable text; it only seeds the card number and barcode. */
  seed: string;
  /** Who the bot belongs to, and the coding agent it runs on, printed on the card. */
  owner: string;
  engine: string | null;
}

/** A CR80 badge (54 x 86 mm), the size of a real conference or office ID, at a readable scale. */
const CARD_WIDTH = 236;

/** The lanyard is Exec's, as a company's name runs along the strap of a staff badge. */
const STRAP_TEXT = 'EXEC - '.repeat(24);

function hash(seed: string): number {
  let value = 2166136261;
  for (let index = 0; index < seed.length; index += 1) value = Math.imul(value ^ seed.charCodeAt(index), 16777619) >>> 0;
  return value;
}

/** A barcode that is the same for the same seed, so the card never changes under the person's hand. */
function barcode(seed: string): readonly number[] {
  let value = hash(seed);
  return Array.from({ length: 22 }, () => { value = Math.imul(value, 1664525) + 1013904223 >>> 0; return 1 + (value >>> 28) % 3; });
}

const SHEEN = 'linear-gradient(115deg, transparent calc(var(--sheen, 50%) - 24%), '
  + 'color-mix(in srgb, var(--foreground) 14%, transparent) var(--sheen, 50%), transparent calc(var(--sheen, 50%) + 24%))';

/** Each side hides itself while the other faces the viewer; `data-face` is kept by `useSwingingCard`. */
const FRONT = 'group-data-[face=back]:invisible';
const BACK = 'group-data-[face=front]:invisible';

/**
 * A bot's ID on a lanyard, hanging from the top of the panel. Grab it and swing it, or flick it
 * to spin it around; it settles back on its own. Physics is in `useSwingingCard`.
 */
export function IdentityScene({ identity }: { identity: CardIdentity }): React.JSX.Element {
  const stage = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const strapLeft = useRef<SVGPathElement>(null);
  const strapRight = useRef<SVGPathElement>(null);
  const joint = useRef<SVGCircleElement>(null);
  useSwingingCard({ stage, card, strapLeft, strapRight, joint });
  const { color } = appearanceLook(identity.appearance as Parameters<typeof appearanceLook>[0]);
  const number = hash(identity.seed).toString(16).toUpperCase().padStart(8, '0').slice(0, 8);
  return (
    <div ref={stage} className="relative -m-5 h-[calc(100%+2.5rem)] w-[calc(100%+2.5rem)] select-none overflow-hidden [perspective:900px]">
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible">
        {(['left', 'right'] as const).map((side) => (
          <g key={side}>
            <path id={`onboarding-strap-${side}`} ref={side === 'left' ? strapLeft : strapRight} fill="none" strokeWidth="9" className="stroke-foreground/90" />
            <text className="fill-background" fontSize="5.5" fontWeight="700" letterSpacing="1.2" dy="2">
              <textPath href={`#onboarding-strap-${side}`} startOffset="4">{STRAP_TEXT}</textPath>
            </text>
          </g>
        ))}
        <circle ref={joint} r="4.5" className="fill-background stroke-foreground/90" strokeWidth="2" />
      </svg>
      <div
        ref={card}
        style={{ width: CARD_WIDTH, marginLeft: -CARD_WIDTH / 2, marginTop: -CLIP_OFFSET, transformOrigin: `50% ${CLIP_OFFSET}px` }}
        data-face="front"
        className="group absolute left-0 top-0 cursor-grab touch-none active:cursor-grabbing"
      >
        <div className={`relative flex aspect-[54/86] flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating ${FRONT}`}>
          <span aria-hidden="true" className="mx-auto mt-2.5 h-[7px] w-10 shrink-0 rounded-pill border border-border-strong bg-background" />
          <div className="flex items-center justify-between px-4 pt-3">
            <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.22em] text-foreground">Exec</span>
            <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-muted-foreground">Bot ID</span>
          </div>
          <div
            className="mx-4 mt-3 flex min-h-0 flex-1 items-center justify-center rounded-sm border border-border [&_svg]:size-24"
            style={{ background: `color-mix(in srgb, var(--bot-${color}) 16%, var(--card))` }}
          >
            <BotAvatar preset={identity.appearance} size="lg" seed={identity.seed} />
          </div>
          <div className="shrink-0 px-4 pt-3.5">
            <p className="truncate text-[20px] font-semibold leading-tight tracking-[-0.02em] text-foreground">{identity.name}</p>
            <p className="mt-0.5 truncate text-[11.5px] text-muted-foreground">{identity.line}</p>
          </div>
          <dl className="mx-4 mt-3 grid shrink-0 grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border pt-2.5 font-mono text-[8.5px] uppercase leading-none tracking-[0.1em]">
            <div className="min-w-0"><dt className="text-muted-foreground">Owner</dt><dd className="mt-1 truncate text-foreground/85">{identity.owner}</dd></div>
            <div className="min-w-0"><dt className="text-muted-foreground">Runs on</dt><dd className="mt-1 truncate text-foreground/85">{identity.engine ?? 'Not set'}</dd></div>
          </dl>
          <div className="flex shrink-0 items-end justify-between px-4 pb-3.5 pt-3">
            <span className="font-mono text-[8.5px] uppercase leading-none tracking-[0.1em] text-muted-foreground">No. {number}</span>
            <span aria-hidden="true" className="flex h-5 items-stretch gap-px">
              {barcode(identity.seed).map((width, index) => (
                <span key={index} style={{ width }} className="bg-foreground/70" />
              ))}
            </span>
          </div>
          <span aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ background: SHEEN }} />
        </div>
        <div className={`absolute inset-0 flex items-center justify-center rounded-card border border-border-strong bg-card shadow-floating [transform:rotateY(180deg)] ${BACK}`}>
          <span className="font-mono text-[24px] font-semibold lowercase tracking-[-0.04em] text-foreground/80">exec</span>
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit]" style={{ background: SHEEN }} />
        </div>
      </div>
      <p aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-4 text-center type-hint normal-case tracking-normal text-muted-foreground">Drag the card</p>
    </div>
  );
}
