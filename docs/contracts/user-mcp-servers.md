# User-configured MCP servers

Settings > MCP connections has two directions. Tools for Exec configures servers that agents inside Exec may use. Exec in other apps retains the separately approved connections that expose Exec tools to outside clients.

## Configuration and ownership

`user_mcp_server_list`, `user_mcp_server_upsert`, `user_mcp_server_remove` and `user_mcp_server_reset` are finite native Console operations. They require the current authenticated native subscriber and account. Remote clients and delegated agents cannot manage or read these settings.

The registry is local to one signed-in user. It is stored atomically in the system credential store, including configuration, environment values and request headers. SQLite does not store these credentials. Public records return key names instead of header/environment values. Secret values are accepted only on explicit edits. Omission preserves saved values only when the agent and server destination are unchanged; `{}` explicitly clears them. Changing the agent, URL, program, arguments or connection type requires explicit credential re-entry. Renaming or disabling an otherwise unchanged server retains its saved values.

Mutations carry `expected_revision`. A mismatch fails without a write; the UI retains the draft and asks for a deliberate refresh. Revisions are bounded to JavaScript's safe-integer range. The registry is bounded to 16 servers and 64 KiB. Names are unique per agent, and Exec's built-in server names are reserved.

Stdio configuration keeps a program and an argument array separate, and Exec itself never starts a shell.
The form refuses a shell given an inline script, such as `bash -c`, only to prevent mistakes.
That check is not a security boundary: any saved program runs with the agent's own authority and can start a shell. HTTP requires HTTPS, except loopback development endpoints; URL credentials, fragments, invalid headers and control characters are refused. Headers and environment values never enter command-line arguments.

## Admission and runtime

Only newly created, explicitly admitted owner chats can receive saved servers. Migration 71 adds a durable eligibility marker without granting access to old conversations. Scoped, Canvas, delegated, external-client-derived, automated and read-only conversations do not acquire this marker. Resumption requires the existing marker, current provenance checks and fresh native account authority. Non-native callers cannot reuse an already-connected marked chat. Adoption by automation, a delegated worker, external capabilities or a Loop permanently removes the marker, even if the adopting records are later purged. Deleting old Run records cannot turn a worker into an eligible owner chat.

Native admission resolves enabled servers for the selected agent and sends a private, bounded `customMcpConfig` snapshot on session create/resume. The renderer cannot supply this field. It is never saved in conversation history or emitted in UI events. Core validates again before launch and keeps custom descriptors separate from Exec's first-party capabilities.

The settings UI groups Managed agents and Terminal agents. Managed Claude Code, Codex and OpenCode accept local-command and HTTP configuration; managed Copilot, Kimi Code and Grok Build accept local commands through their ACP adapters. Native validation remains authoritative when the UI limits a connection type. Claude receives server descriptors through the SDK private dynamic control channel after initialization, not through initial options that the SDK serializes into command-line arguments. Codex receives private thread start/resume configuration through its control channel. OpenCode receives each saved server through its authenticated private API after it starts.
It does not receive them in its environment, because every other server it starts would inherit that environment.
A saved server replaces a same-name server from the person's own OpenCode configuration for that chat only, and the vendor files stay untouched. Vendor configuration files remain untouched, and third-party tools retain vendor approval behavior.

Only reviewed agents appear in the setup selector. Unsupported terminal CLIs retain their own MCP configuration; adding a selector entry alone must never claim runtime support. Unsupported agents and remote connection types fail explicitly. Pi's protected first-party MCP client is unchanged. OAuth account linking and automatic token refresh are not implemented by this form; services needing credentials use explicit request headers/environment values.

Saved tools are optional.
A new or resumed chat, and a new terminal, reads saved tools without ever showing a credential store access prompt.
If the store is locked, unreadable, would need a prompt or is silent for five seconds, that chat or terminal starts without its saved tools.
Settings reads and saves may prompt, because a person is there to answer, and Settings reports the failure when it cannot open the store.
Chats that predate migration 71, read-only chats, chats with explicit grants and callers other than the native Console never receive saved tools, and give no message.
Entries that no longer satisfy the current rules are ignored, and the next save removes them.
A registry that is oversized or structurally corrupt fails with `mcp_settings_corrupt`, and Settings then offers a confirmed reset.
`user_mcp_server_reset` clears only such a registry and takes no revision.
It refuses a readable registry, so a stale window can never wipe healthy settings, and it never judges a store that could not be opened, so a locked Keychain is not mistaken for damage.
A reset removes every saved server and its credentials, and the registry restarts at the next revision.
Saves are serialized, so a second save waits and then fails only if its revision is stale.

Like existing agent API keys, account-scoped configuration remains saved securely across sign-out; removing a server explicitly removes its credentials.

Saving, disabling or removing configuration affects new chats and later resumptions. Existing live vendor connections keep their current configuration. The UI describes that lifetime rather than promising immediate disconnection.

## Verification

Focused tests cover public redaction, revision conflicts, retained credentials, explicit clearing, connection-type changes, native ownership, durable admission, restricted modes, vendor create/resume parity and credential-safe startup errors. An owned stdio/HTTP fixture probe exercises actual Codex discovery and tool calls without model execution. Verification evidence is under `planning/verification/external-mcp/user-servers/`.

The existing Playwright settings suite now includes MCP connections in its all-tabs navigation. `14b-settings-mcp-servers.spec.ts` drives server creation, reopening, edits, credential omission/clearing, destination changes, toggles, removal, revision conflicts and failure recovery. `14c-settings-mcp-clients.spec.ts` drives folder-scoped approval, dependent and explicitly granted permissions, configuration selection/copying, reload persistence, disconnection and safe failure recovery. Both use the production renderer and finite IPC clients against the existing contract-validating in-memory host, in WebKit and Chromium. The normal `desktop-e2e` CI workflow discovers them automatically.

These browser integration tests do not access the system credential store or certify a vendor IDE. Native authority/storage tests, agent-adapter process tests and the Python stdio client cover those separate boundaries. The browser fixture retains public metadata only; its persistence assertions apply across renderer reloads, not native app restarts. Clipboard assertions use a page-local implementation and never alter the person's clipboard.

## Terminal launch configuration

Terminal Copilot has a separate target, `terminal:curated:copilot`, so configuring its managed adapter does not silently grant the terminal CLI the same credentials. Fresh launches and native resume redemptions resolve the latest saved configuration at spawn time. Generic shells, custom terminal executables, delegated workers and automated launches do not read these settings. No credential snapshot is stored in a resume ticket.

Copilot receives a session-only `--additional-mcp-config` overlay. Environment and request-header values are random child-environment references in the argument, with their actual values supplied only to the approved terminal process. The agent can access those environment values, including through programs it launches; they are not a security boundary against the approved agent itself. Program/argument strings and URL endpoints are literal vendor configuration, and arguments appear in the process list, so credentials belong in environment values or request headers. Terminal URLs containing query strings are refused so authentication must use request headers. Existing user/server configuration and vendor approvals remain in effect. Exec does not run `mcp add` for these saved servers or alter vendor files.

This terminal path relies on Copilot's documented session overlay and environment/header expansion: [GitHub CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference). The installed Qwen override does not expand credential references; the installed Command Code has no reviewed per-launch MCP flag. Kimi's home override also changes authentication/session roots, and other terminal CLIs require different configuration mechanisms. Those paths are not advertised as automatic setup.
