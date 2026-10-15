import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'

const script = fileURLToPath(new URL('../dev/qa.mjs', import.meta.url))
const loader = fileURLToPath(new URL('./fixtures/qa-preflight-register.mjs', import.meta.url))
const defaultBase = fileURLToPath(new URL('../../../../../planning/visual-qa/exec-canvas-input/', import.meta.url)).replace(/\/$/, '')
const temporary: string[] = []
const allocations: string[] = []

afterEach(async () => {
  await Promise.all([...temporary.splice(0), ...allocations.splice(0)].map(path => rm(path, { recursive: true, force: true })))
})

async function fixture() {
  const path = await mkdtemp(join(tmpdir(), 'exec-canvas-qa-preflight-'))
  temporary.push(path)
  return path
}

async function invoke(args: string[], fixturePath: string) {
  const marker = join(fixturePath, 'server-started')
  const result = await new Promise<{ exit: number | string | null, stderr: string }>(resolve => {
    execFile(process.execPath, ['--import', loader, script, ...args], {
      env: { ...process.env, EXEC_CANVAS_QA_PREFLIGHT_MARKER: marker },
      timeout: 5_000,
      maxBuffer: 32 * 1024,
    }, (error, _stdout, stderr) => resolve({ exit: error?.code ?? 0, stderr }))
  })
  const output = /^Canvas QA artifacts: (.+)$/m.exec(result.stderr)?.[1]
  if (output && dirname(output) === defaultBase) allocations.push(output)
  const started = await access(marker).then(() => true, () => false)
  return { ...result, output, started }
}

test('refuses existing output before starting Vite and preserves prior evidence bytes', async () => {
  const root = await fixture()
  const output = join(root, 'retained')
  await mkdir(output)
  const files = [['report.json', Buffer.from('{"prior":"raw"}\n')], ['fixture-2000.png', Buffer.from([137, 80, 78, 71, 1])]] as const
  await Promise.all(files.map(([name, bytes]) => writeFile(join(output, name), bytes)))
  const result = await invoke(['--output-dir', output], root)
  expect(result.exit).not.toBe(0)
  expect(result.stderr).toContain('EEXIST')
  expect(result.started).toBe(false)
  await Promise.all(files.map(async ([name, bytes]) => expect(await readFile(join(output, name))).toEqual(bytes)))
})

test.each([
  ['--unknown'],
  ['--output-dir'],
  ['--output-dir', 'relative/path'],
  ['--output-dir', '/tmp/example', '--output-dir', '/tmp/other'],
  ['--output-dir', '/tmp/example', '--unknown'],
])('invalid arguments fail before Vite: %j', async (...args: string[]) => {
  const result = await invoke(args, await fixture())
  expect(result.exit).not.toBe(0)
  expect(result.stderr).toMatch(/Usage: qa\.mjs|must be an absolute path/)
  expect(result.started).toBe(false)
})

test('requires an existing explicit parent before Vite', async () => {
  const root = await fixture()
  const result = await invoke(['--output-dir', join(root, 'missing', 'run')], root)
  expect(result.stderr).toContain('ENOENT')
  expect(result.started).toBe(false)
  await expect(access(join(root, 'missing'))).rejects.toThrow()
})

test('an explicit fresh directory is retained when Vite startup fails', async () => {
  const root = await fixture()
  const output = join(root, 'run')
  const result = await invoke(['--output-dir', output], root)
  expect(result.started).toBe(true)
  expect(result.output).toBe(output)
  await expect(access(output)).resolves.toBeUndefined()
})

test('two default runs allocate separate directories without changing the shared base', async () => {
  const first = await invoke([], await fixture())
  const second = await invoke([], await fixture())
  expect(first.started).toBe(true)
  expect(second.started).toBe(true)
  expect(first.output).toBeDefined()
  expect(second.output).toBeDefined()
  expect(first.output).not.toBe(second.output)
  for (const result of [first, second]) {
    expect(isAbsolute(result.output!)).toBe(true)
    expect(dirname(result.output!)).toBe(defaultBase)
    await expect(access(result.output!)).resolves.toBeUndefined()
  }
})
