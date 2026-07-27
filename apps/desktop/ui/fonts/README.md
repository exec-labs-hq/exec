# Fonts

Exec currently uses native system font stacks declared in `ui/styles/index.css`.
This keeps authentication, onboarding, and app chrome immediately readable on
first paint without depending on font downloads or missing local assets.

If branded fonts are introduced later, ship actual WOFF2 files in this folder
and add matching `@font-face` declarations in `ui/styles/index.css` in the same
change. Do not declare files that are absent: WebKit may block text while a
missing face is being resolved.
