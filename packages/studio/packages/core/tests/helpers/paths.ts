import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The Studio root is marked explicitly instead of counting parent directories. */
export function workspaceRoot(from = dirname(fileURLToPath(import.meta.url))): string {
  for (let dir = from; ; dir = dirname(dir)) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).execStudioRoot === true) return dir
    if (dirname(dir) === dir) throw new Error(`No workspace root above ${from}`)
  }
}

/** Fixtures shared across the repository; a module import would escape the package root. */
export const FIXTURES = join(workspaceRoot(), 'test/fixtures')

/** A file inside this package, for assets that are not modules. */
export function corePackagePath(...segments: string[]): string {
  return join(
    dirname(createRequire(import.meta.url).resolve('@exec-studio/core/package.json')),
    ...segments
  )
}
