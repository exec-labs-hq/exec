const vite = `
import { writeFileSync } from 'node:fs'
export async function createServer() {
  writeFileSync(process.env.EXEC_CANVAS_QA_PREFLIGHT_MARKER, 'started', {flag: 'wx'})
  throw new Error('QA preflight crossed the Vite startup boundary.')
}`
const playwright = 'export const chromium = {launch() {throw new Error("Browser startup is forbidden in preflight tests.")}}'

export async function resolve(specifier, context, nextResolve) {
  const source = specifier === 'vite' ? vite : specifier === 'playwright' ? playwright : null
  if (source === null) return nextResolve(specifier, context)
  return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true }
}
