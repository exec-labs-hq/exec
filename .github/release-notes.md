### Install

1. Download the DMG for your Mac:
   - Apple Silicon (M1 or later): `Exec-macOS-arm64.dmg`
   - Intel: `Exec-macOS-x86_64.dmg`
2. Open it and drag **Exec** to **Applications**.

### First launch

Exec is not notarized by Apple yet, so macOS asks you to confirm the first launch once.
Open Exec, dismiss the warning, then go to **System Settings, Privacy & Security** and choose **Open Anyway**.
Or run `xattr -dr com.apple.quarantine /Applications/Exec.app` in Terminal.

Updates inside Exec are checked against a signing key built into the app, so they open without this step.
