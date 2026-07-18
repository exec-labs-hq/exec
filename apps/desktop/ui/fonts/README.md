# Fonts

Vox uses the primary Inter UI family across body, heading, and display roles,
with Spline Sans Mono reserved for transcript/code surfaces.

`ui/styles/index.css` declares optional `@font-face` rules pointing at the files
below. Missing files fall through to the system stacks without changing the
token contract.

## Expected filenames

| File | Face |
| --- | --- |
| `inter-variable.woff2` | Inter variable, weights 100–900 |
| `spline-sans-mono-variable.woff2` | Spline Sans Mono variable, 300–700 |

Convert other formats (ttf/otf) to woff2 before adding them; CSS declares only
`format('woff2')`.
