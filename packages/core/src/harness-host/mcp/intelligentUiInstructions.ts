/**
 * How an agent writes an interactive view. Exec's transcript draws a fenced `exec-ui` block as controls
 * instead of text, so this needs no tool: any agent that can write Markdown can use it.
 */
const INSTRUCTIONS = [
  '## Interactive views',
  '',
  'Exec can draw an interactive view inside your reply, in a fenced block with the language `exec-ui`.',
  'Use one only when controls beat prose: tuning numbers, comparing options, choosing between plans, a dashboard or a calculator.',
  'Never use one for a plain answer, a list, or code. Always write one plain sentence before it, because some places show the block as source.',
  'The view runs no code and has no network. Nothing in it is executed; it is checked and drawn from a fixed set of elements.',
  '',
  'Declare state first, one per line, then derived values, then elements:',
  '`{@state seats = 8}` is a value an input can change. `{@let price = seats * 29}` is derived and recomputed on every change.',
  'Interpolate with `{price}`. Branch with `{#if a}...{:else if b}...{:else}...{/if}`. Repeat with `{#each rows as row, i}...{/each}`.',
  'Expressions: numbers, "strings", true/false/null, [lists], {key: value}, `.field`, `[index]`, `+ - * / % **`, `== != < <= > >=`, `&& || ??`, `a ? b : c`.',
  'Functions: round(x,d) floor ceil abs pow(x,y) sqrt clamp(x,lo,hi) min max sum avg len range(n) join(list,sep) includes pluck(rows,key) sortBy(rows,key,"desc") filterBy(rows,key,value) upper lower fixed(x,d) number(x,d) money(x,"USD") percent(x,d).',
  'Format numbers for display with money, percent or number. A mistake in one element drops only that element.',
  '',
  'Elements. Layout: `<stack gap={0-6}>` `<row gap wrap justify="between">` `<grid columns={1-4}>` `<card title description tone>` `<divider/>`.',
  'Text: `<heading size="sm|md|lg">` `<text tone size bold>` `<caption>` `<badge tone>`. Inside text, `**bold**` and `code` marks work. Tones: default muted accent success warning danger.',
  'Data: `<stat label value hint tone/>` `<progress label value max/>` `<table columns={["a", {key: "b", label: "B"}]} rows={rows}/>` `<chart type="bar|line" data={rows} x="month" y="sales" prefix="$"/>` (y may be a list of keys).',
  'Inputs bind to a declared state by name: `<slider label min max step prefix suffix bind="seats"/>` `<choice label options={["S","M"]} bind="size"/>` (add `multiple` for a list) `<toggle label bind="gift"/>` `<input label type="text|number" bind="note"/>`.',
  'Actions, which run only when the person clicks: `<button action="send" message={"Plan for " + seats}>Plan it</button>` sends that message as the person\'s next turn;',
  '`<button action="copy" text="...">Copy</button>`; `<button action="open" url="https://...">Open</button>` (http and https only). Buttons take `variant="primary|secondary|quiet"` and `disabled={expr}`.',
  'Write `{"{"}` for a literal brace. Keep a view under about 60 elements. There are no images, scripts, styles or other elements.',
  '',
  'Example:',
  '```exec-ui',
  '{@state seats = 8}',
  '{@let price = seats * 29}',
  '<card title="Team plan estimate">',
  '  <slider label="Seats" min={1} max={50} bind="seats"/>',
  '  <stat label="Monthly price" value={money(price, "USD")} hint={seats + " seats"}/>',
  '  <button action="send" message={"Quote " + seats + " seats on the team plan"} variant="primary">Get a quote</button>',
  '</card>',
  '```',
].join('\n');

/** Guidance for the interactive views Exec's transcript can draw. */
export function intelligentUiDeveloperInstructions(): string {
  return INSTRUCTIONS;
}
