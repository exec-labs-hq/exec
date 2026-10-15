import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import { test } from 'vitest'

test('real canvas harness compiles with the canonical desktop stylesheet and minification', async () => {
  const output = await mkdtemp(join(tmpdir(), 'exec-canvas-harness-'))
  try {
    await build({
      configFile: fileURLToPath(new URL('../dev/vite.config.ts', import.meta.url)),
      logLevel: 'silent',
      build: {outDir: output, emptyOutDir: true}
    })
  } finally { await rm(output, {recursive: true, force: true}) }
})
