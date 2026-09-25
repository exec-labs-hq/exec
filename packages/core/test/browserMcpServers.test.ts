/**
 * The built-in browser MCP descriptor, the single source every agent injects.
 *
 * These tests pin the two invariants the universal injection depends on: the
 * list is empty (and so a no-op) unless the app has published a live endpoint,
 * and when it has, the descriptor is a bearer-authed HTTP server the ACP
 * `newSession` contract accepts verbatim.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BROWSER_MCP_SERVER_NAME,
  BROWSER_MCP_TOKEN_ENV,
  BROWSER_MCP_URL_ENV,
  browserMcpChildEnvironment,
  browserMcpEndpointFromEnv,
  browserMcpServers,
  browserPromptPreamble,
  browserToolDeveloperInstructions,
  claudeBrowserMcpServers,
  codexBrowserMcpArgs,
  openCodeBrowserMcpConfig,
} from '../src/harness-host/mcp/browserMcpServers.js';

test('no server when the endpoint is absent', () => {
  assert.deepEqual(browserMcpServers({}), []);
  assert.deepEqual(browserMcpServers({ url: 'http://127.0.0.1:9/mcp' }), []);
  assert.deepEqual(browserMcpServers({ token: 'abc' }), []);
});

test('blank or whitespace values are treated as absent', () => {
  assert.deepEqual(browserMcpServers({ url: '   ', token: 'abc' }), []);
  assert.deepEqual(browserMcpServers({ url: 'http://127.0.0.1:9/mcp', token: '  ' }), []);
});

test('a live endpoint yields one bearer-authed http server', () => {
  const servers = browserMcpServers({ url: '  http://127.0.0.1:8321/mcp  ', token: '  s3cret  ' });
  assert.deepEqual(servers, [
    {
      type: 'http',
      name: BROWSER_MCP_SERVER_NAME,
      url: 'http://127.0.0.1:8321/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer s3cret' }],
    },
  ]);
});

test('endpoint is read from the documented environment keys', () => {
  const endpoint = browserMcpEndpointFromEnv({
    EXEC_BROWSER_MCP_URL: 'http://127.0.0.1:7777/mcp',
    EXEC_BROWSER_MCP_TOKEN: 'tok',
  });
  assert.equal(endpoint.url, 'http://127.0.0.1:7777/mcp');
  assert.equal(endpoint.token, 'tok');
  assert.equal(browserMcpServers(endpoint).length, 1);
});

test('only a validated endpoint reaches a vendor child environment', () => {
  assert.deepEqual(browserMcpChildEnvironment({ url: 'http://localhost:7000/mcp', token: 'tok' }), {});
  assert.deepEqual(browserMcpChildEnvironment({ url: 'http://127.0.0.1:7000/mcp', token: 'tok' }), {
    [BROWSER_MCP_URL_ENV]: 'http://127.0.0.1:7000/mcp',
    [BROWSER_MCP_TOKEN_ENV]: 'tok',
  });
});

test('Codex receives an ephemeral MCP override instead of a configuration-file write', () => {
  assert.deepEqual(
    codexBrowserMcpArgs({ url: 'http://127.0.0.1:7000/mcp', token: 'tok' }),
    [
      '--config',
      'mcp_servers.exec-browser.url="http://127.0.0.1:7000/mcp"',
      '--config',
      'mcp_servers.exec-browser.bearer_token_env_var="EXEC_BROWSER_MCP_TOKEN"',
    ],
  );
  assert.deepEqual(codexBrowserMcpArgs({ url: 'http://localhost:7000/mcp', token: 'tok' }), []);
});

test('Claude receives the same authenticated HTTP endpoint through its SDK options', () => {
  assert.deepEqual(claudeBrowserMcpServers({ url: 'http://127.0.0.1:7000/mcp', token: 'tok' }), {
    'exec-browser': {
      type: 'http',
      url: 'http://127.0.0.1:7000/mcp',
      headers: { Authorization: 'Bearer tok' },
    },
  });
});

test('no steering instructions when the endpoint is absent', () => {
  assert.equal(browserToolDeveloperInstructions({}), '');
  assert.equal(browserToolDeveloperInstructions({ url: 'http://127.0.0.1:9/mcp' }), '');
  // A non-loopback host is not a real local endpoint, so no instruction is asserted.
  assert.equal(browserToolDeveloperInstructions({ url: 'http://localhost:9/mcp', token: 'tok' }), '');
});

test('steering instructions name the built-in browser and forbid global browser skills', () => {
  const text = browserToolDeveloperInstructions({ url: 'http://127.0.0.1:8321/mcp', token: 's3cret' });
  assert.match(text, new RegExp(BROWSER_MCP_SERVER_NAME));
  assert.match(text, /browser_open/);
  assert.match(text, /browser_navigate/);
  assert.match(text, /browser_read/);
  assert.match(text, /browser_snapshot/);
  assert.match(text, /browser_click/);
  assert.match(text, /browser_type/);
  assert.match(text, /browser_scroll/);
  assert.match(text, /browser_press_key/);
  // The line that stops any other product's browser skill/tool from winning,
  // stated generically so it covers N different agent control planes, not one named tool.
  assert.match(text, /Do not use any other browser, browser skill, or browser tool/);
  // The token must never leak into the prompt.
  assert.doesNotMatch(text, /s3cret/);
});

test('OpenCode configuration keeps the browser token in its environment placeholder', () => {
  const config = openCodeBrowserMcpConfig(
    { url: 'http://127.0.0.1:7000/mcp', token: 'tok' },
    JSON.stringify({ mcp: { servers: { existing: { type: 'remote', url: 'https://example.com/mcp' } } } }),
  );
  assert.ok(config);
  assert.deepEqual(JSON.parse(config), {
    mcp: {
      servers: {
        existing: { type: 'remote', url: 'https://example.com/mcp' },
        'exec-browser': {
          type: 'remote',
          url: 'http://127.0.0.1:7000/mcp',
          oauth: false,
          codemode: false,
          headers: { Authorization: 'Bearer {env:EXEC_BROWSER_MCP_TOKEN}' },
        },
      },
    },
  });
  assert.equal(openCodeBrowserMcpConfig({ url: 'http://127.0.0.1:7000/mcp', token: 'tok' }, '{invalid'), undefined);
  assert.equal(openCodeBrowserMcpConfig({ url: 'http://127.0.0.1:7000/mcp', token: 'tok' }, '[]'), undefined);
});

test('browserPromptPreamble prepends instructions on first turn and preserves user text', () => {
  const endpoint = { url: 'http://127.0.0.1:8321/mcp', token: 's3cret' };
  const preambled = browserPromptPreamble('Inspect the webpage', endpoint, false);
  assert.match(preambled, /exec-browser/);
  assert.match(preambled, /Inspect the webpage$/);

  // When already steered, userText is untouched
  assert.equal(browserPromptPreamble('Inspect the webpage', endpoint, true), 'Inspect the webpage');

  // When endpoint is absent, userText is untouched
  assert.equal(browserPromptPreamble('Inspect the webpage', {}, false), 'Inspect the webpage');
});

