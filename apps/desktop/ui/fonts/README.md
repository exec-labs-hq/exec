# Fonts — not committed

No font binaries live in this repo. `ui/styles/tokens.css` declares
`@font-face` rules pointing at `/fonts/*.woff2`; drop the files listed below
into this directory and they activate. Missing files are harmless — the CSS
stacks fall back to shape-matched system/OFL fonts.

## But Head (display serif)

- Source: <https://github.com/gitbutlerapp/but-head> — download `/font/but-head.zip`.
- **License unverified** (report §13, risk 2) → do **not** commit the binary.
- Fallback chain: Instrument Serif (OFL) → Georgia. The app renders with the
  same layout metrics either way.

## Expected filenames

| File | Face |
| --- | --- |
| `but-head.woff2` | But Head regular (display) |
| `inter-variable.woff2` | Inter variable, weights 100–900 (UI) |
| `spline-sans-mono-variable.woff2` | Spline Sans Mono variable, 300–700 (transcripts) |

Convert other formats (ttf/otf) to woff2 before dropping in — the CSS only
declares `format('woff2')`.
