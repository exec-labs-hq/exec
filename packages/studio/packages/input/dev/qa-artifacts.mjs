import { randomUUID } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

export async function allocateQaArtifacts(args, defaultBase) {
  if (args.length !== 0 && (args.length !== 2 || args[0] !== '--output-dir')) {
    throw new Error('Usage: qa.mjs [--output-dir <absolute-path>]')
  }
  const explicit = args.length === 2
  if (explicit && (!args[1] || !isAbsolute(args[1]))) {
    throw new Error('The QA output directory must be an absolute path.')
  }
  let output
  if (explicit) {
    output = args[1]
    if (!(await stat(dirname(output))).isDirectory()) {
      throw new Error('The QA output directory must have an existing parent directory.')
    }
  } else {
    await mkdir(defaultBase, { recursive: true })
    const timestamp = new Date().toISOString().replaceAll(':', '-')
    output = join(defaultBase, `${timestamp}-${randomUUID()}`)
  }
  // An existing final directory, file or symlink always fails here.
  await mkdir(output)
  return output
}
