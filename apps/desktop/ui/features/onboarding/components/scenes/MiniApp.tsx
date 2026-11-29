import { Icon } from '@astryxdesign/core/Icon';

import { ArchiveGlyph, BrowserGlyph, SearchGlyph } from '../../../../components/icons/index.js';

const PRODUCTS = [
  { name: 'Ethiopia', note: 'Floral, bright', price: '$18', tone: 'from-agent/45 to-agent/10' },
  { name: 'Colombia', note: 'Caramel, cocoa', price: '$16', tone: 'from-foreground/20 to-foreground/5' },
  { name: 'Kenya', note: 'Berry, citrus', price: '$19', tone: 'from-agent/25 to-foreground/10' },
] as const;

/** The size each page is drawn at, like a real screen, before it is scaled down into its frame. */
const NATURAL = { desktop: [720, 500], video: [800, 450], mobile: [300, 600] } as const;
export type MiniAppVariant = keyof typeof NATURAL;

/**
 * A dummy storefront, the design the canvas and video scenes pretend the bot made. Pure markup, no engine.
 * Drawn at a natural screen size and scaled to `width`, so type and spacing keep real proportions.
 */
export function MiniApp({ variant, width }: { variant: MiniAppVariant; width: number }): React.JSX.Element {
  const [w, h] = NATURAL[variant];
  const scale = width / w;
  const mobile = variant === 'mobile';
  return (
    <div style={{ width, height: h * scale }} className="overflow-hidden">
      <div style={{ width: w, height: h, transform: `scale(${scale})`, transformOrigin: 'top left' }} className="flex flex-col bg-background text-foreground">
        <div className={`flex shrink-0 items-center gap-3 border-b border-border ${mobile ? 'px-5 py-4' : 'px-8 py-4'}`}>
          <span className="flex size-7 items-center justify-center rounded-sm bg-agent text-primary-foreground"><Icon icon={BrowserGlyph} size="xsm" color="inherit" /></span>
          <span className="text-base font-semibold tracking-tight">Ember</span>
          {mobile ? null : <span className="ml-6 flex gap-6 text-sm text-muted-foreground"><span>Shop</span><span>Roasters</span><span>Journal</span></span>}
          <span className="ml-auto flex items-center gap-4 text-muted-foreground">
            <Icon icon={SearchGlyph} size="xsm" color="inherit" />
            <span className="flex items-center gap-1.5 rounded-pill bg-muted px-2.5 py-1 text-sm text-foreground"><Icon icon={ArchiveGlyph} size="xsm" color="inherit" />2</span>
          </span>
        </div>
        <div className={`flex min-h-0 flex-1 gap-8 ${mobile ? 'flex-col px-5 py-6' : 'items-center px-8 py-8'}`}>
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <span className="text-xs font-medium uppercase tracking-widest text-agent">Small batch</span>
            <span className={`text-balance font-semibold leading-[1.1] tracking-tight ${mobile ? 'text-3xl' : variant === 'video' ? 'text-5xl' : 'text-4xl'}`}>Coffee roasted the morning it ships</span>
            {mobile ? null : <span className="max-w-[320px] text-base text-muted-foreground">Single-origin beans from farms we know by name.</span>}
            <span className="mt-2 w-fit rounded-sm bg-foreground px-4 py-2 text-sm font-medium text-background">Shop beans</span>
          </div>
          <div className={`shrink-0 rounded-card bg-gradient-to-br from-agent/55 via-agent/15 to-foreground/10 ${mobile ? 'h-32 w-full' : 'size-40'}`} />
        </div>
        {variant === 'video' ? null : <div className={`grid shrink-0 gap-3 border-t border-border bg-sidebar/50 ${mobile ? 'grid-cols-2 p-5' : 'grid-cols-3 px-8 py-5'}`}>
          {PRODUCTS.slice(0, mobile ? 2 : 3).map((p) => (
            <div key={p.name} className="flex flex-col gap-1.5 rounded-sm border border-border bg-card p-2.5">
              <div className={`rounded-sm bg-gradient-to-br ${p.tone} h-16`} />
              <span className="flex items-center justify-between text-sm"><span className="font-medium">{p.name}</span><span className="text-muted-foreground">{p.price}</span></span>
              {mobile ? null : <span className="text-xs text-muted-foreground">{p.note}</span>}
            </div>
          ))}
        </div>}
      </div>
    </div>
  );
}
