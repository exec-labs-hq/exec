import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { gzipSync } from 'node:zlib';

import { ustarHeader } from './node-archive.mjs';
import { DARWIN_NODE_TARGETS, selectStandaloneNode } from './standalone-node.mjs';

const SYSTEM_OTOOL_OUTPUT = (exe, arch = 'arm64') => `${exe} (architecture ${arch}):
\t/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation (compatibility version 150.0.0, current version 4424.1.255)
\t/System/Library/Frameworks/Security.framework/Versions/A/Security (compatibility version 1.0.0, current version 61901.101.4)
\t/usr/lib/libc++.1.dylib (compatibility version 1.0.0, current version 2100.43.0)
\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;

const HOMEBREW_OTOOL_OUTPUT = (exe) => `${exe}:
\t@rpath/libnode.147.dylib (compatibility version 0.0.0, current version 0.0.0)
\t/opt/homebrew/opt/icu4c@78/lib/libicui18n.78.dylib (compatibility version 78.0.0, current version 78.3.0)
\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0, current version 1356.0.0)
`;

async function writeExecutable(filePath, content = '#!/usr/bin/env sh\necho v22.23.5\n') {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, { mode: 0o755 });
  await chmod(filePath, 0o755);
  return realpath(filePath);
}

function buildNodeTarGz(prefix, bodyText = '#!/usr/bin/env sh\necho v22.23.5\n') {
  const body = Buffer.from(bodyText, 'utf8');
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
  const tarGz = gzipSync(Buffer.concat([
    ustarHeader(`${prefix}/bin/node`, body.length, 0o755, '0'),
    body,
    pad,
    Buffer.alloc(1024),
  ]));
  return { tarGz, sha256: createHash('sha256').update(tarGz).digest('hex') };
}

function createOtoolRunner(brewNode, oldNode = null) {
  return async (cmd, args) => {
    const target = await realpath(cmd === '/usr/bin/otool' ? args.at(-1) : cmd);
    if (cmd === '/usr/bin/otool') {
      return { stdout: target === brewNode ? HOMEBREW_OTOOL_OUTPUT(target) : SYSTEM_OTOOL_OUTPUT(target, args[1]) };
    }
    return { stdout: target === oldNode ? 'v20.16.0\n' : 'v22.23.5\n' };
  };
}

test('hermetic Intel builds use a pinned running Node and reject an ambient replacement', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-standalone-intel-pinned-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = await writeExecutable(path.join(root, 'node'));
  const options = {
    architecture: 'x64', hostArch: 'x64', execPath: runtime, searchPath: root,
    hermetic: true, allowDownload: false,
  };
  await assert.rejects(selectStandaloneNode({ ...options, runCommand: createOtoolRunner() }), /Install a standalone x64 Node/);

  const probes = [];
  const resolved = await selectStandaloneNode({
    ...options,
    hashRunningNode: async (file) => {
      assert.equal(file, runtime);
      return { sha256: DARWIN_NODE_TARGETS.x64.binarySha256 };
    },
    runCommand: async (command, args) => {
      probes.push(command);
      return createOtoolRunner()(command, args);
    },
  });
  assert.equal(resolved, runtime);
  assert.deepEqual(probes, ['/usr/bin/otool', runtime]);
});

test('falls back to SHA-256-pinned cached Darwin standalone Node when ambient Node links Homebrew dylibs, then serves warm cache offline', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-standalone-node-')));
  try {
    const brewNode = await writeExecutable(path.join(root, 'homebrew/bin/node'), '#!/usr/bin/env sh\necho v25.2.0\n');
    const oldNode = await writeExecutable(path.join(root, 'usr-local/bin/node'), '#!/usr/bin/env sh\necho v20.16.0\n');
    const cacheDir = path.join(root, 'cache');
    const { tarGz, sha256 } = buildNodeTarGz('node-v22.23.5-darwin-arm64');
    const runCommand = createOtoolRunner(brewNode, oldNode);
    let fetchCalls = 0;

    const resolved = await selectStandaloneNode({
      architecture: 'arm64',
      hostArch: 'arm64',
      execPath: brewNode,
      searchPath: `${path.dirname(brewNode)}${path.delimiter}${path.dirname(oldNode)}`,
      cacheDir,
      expectedSha256: sha256,
      baseUrl: 'https://fixture.invalid/dist',
      runCommand,
      fetchImpl: async (url) => {
        fetchCalls += 1;
        assert.equal(url, 'https://fixture.invalid/dist/v22.23.5/node-v22.23.5-darwin-arm64.tar.gz');
        return { ok: true, status: 200, body: Readable.from([tarGz]) };
      },
    });

    assert.equal(fetchCalls, 1);
    assert.ok(resolved.startsWith(cacheDir));
    assert.equal(await readFile(resolved, 'utf8'), '#!/usr/bin/env sh\necho v22.23.5\n');

    const warmResolved = await selectStandaloneNode({
      architecture: 'arm64',
      hostArch: 'arm64',
      execPath: brewNode,
      searchPath: path.dirname(brewNode),
      cacheDir,
      expectedSha256: sha256,
      baseUrl: 'https://fixture.invalid/dist',
      runCommand,
      fetchImpl: async () => { throw new Error('offline: warm cache must not touch network'); },
    });
    assert.equal(warmResolved, resolved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('mismatched archive SHA-256 is rejected and never staged', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-standalone-tamper-')));
  try {
    const brewNode = await writeExecutable(path.join(root, 'homebrew/bin/node'));
    const cacheDir = path.join(root, 'cache');
    const { tarGz } = buildNodeTarGz('node-v22.23.5-darwin-arm64');

    await assert.rejects(
      selectStandaloneNode({
        architecture: 'arm64',
        execPath: brewNode,
        searchPath: '',
        cacheDir,
        baseUrl: 'https://fixture.invalid/dist',
        runCommand: createOtoolRunner(brewNode),
        fetchImpl: async () => ({ ok: true, status: 200, body: Readable.from([tarGz]) }),
      }),
      /Pinned Node SHA-256 mismatch/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent cold-cache callers serialize on lock and perform only one download', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-standalone-race-')));
  try {
    const brewNode = await writeExecutable(path.join(root, 'homebrew/bin/node'));
    const cacheDir = path.join(root, 'cache');
    const { tarGz, sha256 } = buildNodeTarGz('node-v22.23.5-darwin-x64');
    const runCommand = createOtoolRunner(brewNode);
    let fetchCalls = 0;

    const results = await Promise.all(
      Array.from({ length: 4 }, () => selectStandaloneNode({
        architecture: 'x64',
        execPath: brewNode,
        searchPath: '',
        cacheDir,
        expectedSha256: sha256,
        baseUrl: 'https://fixture.invalid/dist',
        runCommand,
        fetchImpl: async () => {
          fetchCalls += 1;
          await new Promise((resolve) => setTimeout(resolve, 25));
          return { ok: true, status: 200, body: Readable.from([tarGz]) };
        },
      })),
    );
    assert.equal(fetchCalls, 1);
    assert.equal(new Set(results).size, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('explicit --runtime and EXEC_STANDALONE_NODE fail closed without falling back to cache or PATH', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-standalone-explicit-')));
  try {
    const brewNode = await writeExecutable(path.join(root, 'homebrew/bin/node'));
    const goodPathNode = await writeExecutable(path.join(root, 'good/bin/node'));
    const runCommand = createOtoolRunner(brewNode);

    await assert.rejects(
      selectStandaloneNode({ explicitPath: brewNode, architecture: 'arm64', execPath: goodPathNode, searchPath: path.dirname(goodPathNode), runCommand }),
      /outside the macOS system libraries/u,
    );
    await assert.rejects(
      selectStandaloneNode({ architecture: 'arm64', environment: { EXEC_STANDALONE_NODE: brewNode }, execPath: goodPathNode, searchPath: path.dirname(goodPathNode), runCommand }),
      /outside the macOS system libraries/u,
    );
    await assert.rejects(
      selectStandaloneNode({ architecture: 'arm64', environment: { EXEC_STANDALONE_NODE: 'relative/node' }, execPath: goodPathNode, runCommand }),
      /EXEC_STANDALONE_NODE must be an absolute path/u,
    );
    const dirCandidate = path.join(root, 'dir-with-x-bit');
    await mkdir(dirCandidate, { recursive: true });
    await assert.rejects(
      selectStandaloneNode({ explicitPath: dirCandidate, architecture: 'arm64', runCommand }),
      /regular executable/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('self-heals a corrupted cached binary from the verified archive and enforces maxArchiveBytes and ambient PATH fast-path', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-standalone-heal-')));
  try {
    const brewNode = await writeExecutable(path.join(root, 'homebrew/bin/node'));
    const goodNode = await writeExecutable(path.join(root, 'standalone/bin/node'));
    const cacheDir = path.join(root, 'cache');
    const { tarGz, sha256 } = buildNodeTarGz('node-v22.23.5-darwin-arm64', '#!/usr/bin/env sh\necho clean-v22\n');
    const runCommand = createOtoolRunner(brewNode);

    const fromPath = await selectStandaloneNode({
      architecture: 'arm64',
      execPath: brewNode,
      searchPath: `${path.dirname(brewNode)}${path.delimiter}${path.dirname(goodNode)}`,
      cacheDir,
      runCommand,
      fetchImpl: async () => { throw new Error('must not fetch when standalone Node is in PATH'); },
    });
    assert.equal(fromPath, goodNode);

    await assert.rejects(
      selectStandaloneNode({
        architecture: 'arm64',
        execPath: brewNode,
        searchPath: '',
        cacheDir,
        expectedSha256: sha256,
        maxArchiveBytes: 32,
        baseUrl: 'https://fixture.invalid/dist',
        runCommand,
        fetchImpl: async () => ({ ok: true, status: 200, body: Readable.from([tarGz]) }),
      }),
      /exceeds maximum size/u,
    );

    const staged = await selectStandaloneNode({
      architecture: 'arm64',
      execPath: brewNode,
      searchPath: '',
      cacheDir,
      expectedSha256: sha256,
      baseUrl: 'https://fixture.invalid/dist',
      runCommand,
      fetchImpl: async () => ({ ok: true, status: 200, body: Readable.from([tarGz]) }),
    });
    await writeFile(staged, '#!/usr/bin/env sh\necho tampered\n', { mode: 0o755 });

    const healed = await selectStandaloneNode({
      architecture: 'arm64',
      execPath: brewNode,
      searchPath: '',
      cacheDir,
      expectedSha256: sha256,
      baseUrl: 'https://fixture.invalid/dist',
      runCommand,
      fetchImpl: async () => { throw new Error('must heal from verified cached tar.gz without re-downloading'); },
    });
    assert.equal(healed, staged);
    assert.equal(await readFile(healed, 'utf8'), '#!/usr/bin/env sh\necho clean-v22\n');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
