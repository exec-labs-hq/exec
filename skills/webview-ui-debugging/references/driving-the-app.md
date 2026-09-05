# Driving the running app

## Contents

- Prerequisites
- Finding the window
- Screenshot and click wrappers
- Coordinate math
- Common failure modes

## Prerequisites

- The dev stack is running (`make dev`), and `[harness-host] loaded ... pack(s)` has appeared in its log.
- The terminal running the agent has macOS Accessibility and Screen Recording permission.
  Check Accessibility cheaply:

  ```sh
  osascript -e 'tell application "System Events" to get name of every process whose background only is false'
  ```

  A permission error here means native input is unavailable; ask the human to grant it rather than guessing.
- `swiftc` is present (Xcode Command Line Tools). The helpers in SKILL.md are built once per machine.

## Finding the window

The desktop process is `app-native`. Raise it and read its window rect in points:

```sh
osascript -e 'tell application "System Events" to tell process "app-native" to set frontmost to true'
osascript -e 'tell application "System Events" to tell process "app-native" to repeat with w in windows
log ((name of w) & "|" & (position of w as string) & "|" & (size of w as string))
end repeat'
```

Output is concatenated, for example `Exec|9633|1320859` means position `(96,33)` and size `1320x859`.
The app also owns a small always-on-top overlay window; the large rect is the Console.

## Screenshot and click wrappers

Bind the wrappers to that rect. Replace `96,33,1320,859` with the observed values.

```sh
cat > /tmp/shot.sh <<'EOF'
#!/bin/bash
screencapture -x -o -R96,33,1320,859 /tmp/$1.png && sips -Z 1300 /tmp/$1.png --out /tmp/$1s.png >/dev/null
EOF
cat > /tmp/c.sh <<'EOF'
#!/bin/bash
# c.sh IMGX IMGY - coordinates read off the 1300-wide window screenshot
X=$(python3 -c "print(96 + $1/0.98485)")
Y=$(python3 -c "print(33 + $2/0.98485)")
/tmp/clicker/click $X $Y
EOF
chmod +x /tmp/shot.sh /tmp/c.sh
```

Loop for every step: click, sleep, screenshot, read the image, decide the next click.

```sh
/tmp/c.sh 1062 423 && sleep 1.5 && /tmp/shot.sh step07
```

Then read `/tmp/step07s.png` with the image-capable read tool.

## Coordinate math

On a 2x Retina display, `screencapture -R` captures the region at 2x, and `sips -Z 1300` scales it down.

```
scale  = 1300 / (2 * regionWidthInPoints)
screen = windowOrigin + imageCoordinate / scale
```

For a 1320-point-wide window: `scale = 1300 / 2640 = 0.49242`, and image coordinates map to points with `imageCoordinate / 0.98485`.
Recompute the divisor whenever the window is resized, and re-read the window rect after any resize or display change.

Typing goes to whatever has focus, so click the field first:

```sh
/tmp/c.sh 700 346 && sleep 0.5 && /tmp/clicker/type "build a login page"
```

## Common failure modes

| Symptom | Cause and action |
|---|---|
| Click produces no overlay lines | The first click after activating the window is consumed by activation. Click again. |
| Screenshot shows another application | Another window overlaps the captured rect. Re-raise `app-native` and re-read its rect before capturing. |
| `System Events got an error ... -25208` | `click at` is unreliable. Use the CGEvent helper. |
| Click lands one row off | The page moved after the previous step. Never reuse coordinates across steps; re-screenshot every time. |
| App state resets mid-session | A Fast Refresh remount cleared component state. Re-select repository, agent, and model before re-running the path. |
| Stack died mid-session | `make dev` was interrupted. Restart it, then re-verify from the first step. |
