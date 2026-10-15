# Design JSX cheatsheet

`canvas_render_jsx` takes a JSX string and creates editable canvas nodes. This is scene authoring, not HTML or CSS: classes and arbitrary styles do nothing.

## Elements

`Frame`, `Text`, `Rect`, `Icon`, plus `Component`, `ComponentSet` and `Instance` for reusable parts.
Put text inside `Text`. `Icon` takes an Iconify name, such as `lucide:star`, a size and a color. Prefer icons to emoji. An `Icon` is only `name="lucide:x"`, never a layer name, and an unknown name fails the whole render.
Use current Lucide names, such as `circle-check`, not older ones such as `check-circle-2`.
To look one up, run `canvas_call` with `name` `search_icons` and `args` `{"queries":["check"],"prefix":"lucide"}`.

## Layout

- `flex="row"` or `flex="col"` turns on auto layout. Use it for all content. Without it, children sit on the same origin.
- `w` and `h` take pixels, `"hug"` (size to content) or `"fill"` (the available space in an auto layout parent).
  `"hug"` and `"fill"` only work on a frame that has `flex`. There is no `layout` prop.
  Use hug for cards and long pages instead of guessing heights. Fix sizes only for real viewports, such as 1440 or 390 by 844.
- `gap` is the spacing between children. `p`, `px`, `py`, `pt`, `pr`, `pb` and `pl` are padding. There is no margin.
- `justify` is `start`, `end`, `center` or `between`. `items` is `start`, `end`, `center` or `stretch`.
- `grow` shares leftover space. Wrapping text in a column wants `w="fill"`.
- `position="absolute"` with `x` and `y` is for intentional overlays only.

## Look

- `bg` or `fill` for a background, `color` for text, `stroke` and `strokeWidth` for borders, `rounded` for corners.
- `opacity`, `rotate`, `shadow="0 4 8 #0002"`, `blur`, `overflow="hidden"`.
- Text: `size`, `font`, `weight`, `lineHeight`, `letterSpacing`, `textAlign`.
- Set colors explicitly so contrast is predictable.

## Text

`{` and `}` in text start a JS expression, so a literal brace is a syntax error.
Write `{'{'}` and `{'}'}`, or put a whole snippet in one expression: `{'{ "a": 1 }'}`.

## Names

Give every layer a `name`, such as `Nav`, `Hero`, `Feature card 1`, `Price: Pro`.
Reuse the ids that creation returns instead of searching for the same nodes again.

## Variables

Create variables first (`canvas_variables`, action `create`), then reference them in JSX with `designVar('name')`.
They are real bindings, so changing the variable later restyles every use.
Use `designVar` for every color that has a variable, not the hex. A name that does not exist fails the render.

## Example

```tsx
<Frame name="Pricing card" w={320} h="hug" flex="col" gap={16} p={24} bg="#16181D" rounded={16} stroke="#2A2E36">
  <Text name="Plan" size={14} weight={600} color="#8B93A1">Pro</Text>
  <Text name="Price" size={40} weight={700} color="#FFFFFF">$12 / month</Text>
  <Text name="Summary" w="fill" size={16} lineHeight={24} color="#C5CAD3">Unlimited habits, streaks and weekly reports.</Text>
  <Frame name="Button" w="fill" h={44} flex="row" justify="center" items="center" bg="#6D5EF6" rounded={10}>
    <Text name="Button label" size={15} weight={600} color="#FFFFFF">Start free trial</Text>
  </Frame>
</Frame>
```
