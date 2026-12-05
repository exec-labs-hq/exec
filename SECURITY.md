# Security Policy

## Reporting a vulnerability

Please do not open a public issue for security problems.
Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**.

Include the affected component, steps to reproduce, and the impact you observed.
We aim to acknowledge reports within 3 business days and to share a fix plan within 14 days.

## Scope

In scope: the desktop app, the harness host, the audio engine, the Studio host, and the cloud API in this repository.
Out of scope: vulnerabilities in third-party coding harnesses that Exec launches, which should go to their vendors.

## Handling secrets

Exec keeps credentials in the macOS Keychain or server-side environment variables.
The one exception is the open-source local mode, which stores the provider API keys you enter in a file readable only by your user account (mode 0600) inside the app data folder.
If you find a committed secret, report it privately so it can be rotated.
