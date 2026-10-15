/**
 * `twirlwind` writes radius, font-size and letter-spacing in Tailwind v3's numeric scale, such as
 * `rounded-3`, `text-7` and `tracking-1`, with `px` for one pixel. Tailwind v4 has no such utilities, so
 * the style would silently be lost. Each is rewritten as the arbitrary value it stood for; the numeric
 * step is four pixels, as in v3's spacing scale. Names v4 does define, such as `rounded-lg`, are kept.
 */
const NUMERIC_STEP = /^(-?)(rounded(?:-(?:ss|se|ee|es|tl|tr|br|bl|s|e|t|r|b|l))?|text|tracking)-(\d+|px)$/

const PIXELS_PER_STEP = 4

function toArbitraryValue(utility: string): string {
  const match = NUMERIC_STEP.exec(utility)
  if (!match) return utility
  const [, sign, name, step] = match
  const pixels = step === 'px' ? 1 : Number(step) * PIXELS_PER_STEP
  return `${name}-[${sign}${pixels}px]`
}

/** Literal-value classes only: numeric theme utility names must retain their token binding. */
export function toTailwindV4(classNames: string): string {
  return classNames.split(' ').map(toArbitraryValue).join(' ')
}
