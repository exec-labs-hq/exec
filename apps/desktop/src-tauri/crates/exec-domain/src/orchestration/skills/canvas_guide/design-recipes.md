# Design recipes

Each recipe is a list of steps. Do one step, look at it with `canvas_screenshot`, fix it, then go on.

## Website (a landing page from nothing)

1. Open the canvas. Read the page with `canvas_read` so you do not build on top of something.
2. Make the tokens first with `canvas_variables`: a collection, then colors (`bg`, `surface`, `text`, `muted`, `accent`) and spacing numbers (8, 16, 24, 48, 96).
   One accent color only.
3. Plan the sections in one line each: Nav, Hero, Logos, Features, Pricing, FAQ, Footer. Use real copy for the product.
4. Render the page shell as a skeleton: one `Frame`, `w={1440}`, `h="hug"`, `flex="col"`, named `Landing 1440`, with each section as a named `Frame` with a plain fill and a rough height. The person sees the page at once.
5. Fill each section as its own call with `replace_id` set to that section's id from `nodes`. Keep its name and `w="fill"`, and use auto layout and padding on the 8pt grid. Use `h="hug"` once it has real content.
   Name the layers inside: `Nav links`, `Hero headline`, `Feature card 1`, `Price: Pro`.
6. Screenshot every section as you finish it. Fix wrapping, overlaps and contrast before moving on.
7. Generate the hero image with `canvas_generate_image`, targeting the hero frame or an image rectangle. Wait with `canvas_generation_status`.
8. Bind colors and spacing to the variables from step 2 (`canvas_variables`, action `bind`).
9. Run the checks: `canvas_tools` with `category` set to `Analyze`, then `canvas_call` with `lint`. Fix what it reports.
10. Screenshot the whole page. Finish with one sentence.

## Mobile app screens

1. Tokens first, as above. Use one accent color and one text scale.
2. One frame per screen, 390 by 844, in a row with 80px between them. Use `canvas_create_frame` with the `iphone-393` preset, or `canvas_render_jsx` with `w={390}` and `h={844}`.
3. Keep a shared top bar and a bottom tab bar. Build them once, then clone with `canvas_structure` action `clone`.
4. Build each screen with auto layout: `flex="col"`, `p={24}`, `gap={16}`. Name the screens `01 Onboarding`, `02 Home`, and so on.
5. Screenshot every screen. Then check the set together with `canvas_screenshot` on the page.

## Slide deck

1. Tokens first. Pick one title size, one body size and one accent.
2. One frame per slide, 1920 by 1080, laid out in a row with 120px between them. Name them `Slide 1 Title`, `Slide 2 Problem`.
3. One idea per slide: a headline, at most three short lines, one visual.
4. Reuse a master slide: build it once, clone it with `canvas_structure`, then change the text with `canvas_set_text`.
5. Screenshot each slide and read the text aloud in your head. Cut anything that does not earn its place.

## Editing what is already there

1. `canvas_describe` the selected nodes first. Change only what was asked.
2. Use `canvas_update` for position, size and visibility, `canvas_set_text` for words, `canvas_set_fill` for color and `canvas_set_layout` for spacing.
3. For anything these do not cover, discover it: `canvas_tools`, then `canvas_tool_schema`, then `canvas_apply`.
4. Screenshot the result and compare with what the person asked.
