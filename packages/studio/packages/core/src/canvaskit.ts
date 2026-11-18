import type { CanvasKit, CanvasKitInitOptions } from 'canvaskit-wasm'

import { IS_BROWSER } from './constants'

export interface CanvasKitOptions {
  locateFile?: (file: string) => string
}

export type CanvasKitTarget = 'browser' | 'node'

export type CanvasKitFactory = (
  options: CanvasKitInitOptions,
  target: CanvasKitTarget
) => Promise<CanvasKit>

let browserCanvasKitPromise: Promise<CanvasKit> | null = null
let nodeCanvasKitPromise: Promise<CanvasKit> | null = null
let testFactory: CanvasKitFactory | null = null
let testBrowserMode: boolean | null = null
let activeExportLeases = 0
let exportLeaseGeneration = 0
let zeroExportLeaseWaiters: Array<() => void> = []

const IS_NODE_RUNTIME = typeof process !== 'undefined' && Boolean(process.versions?.node)

function isBrowserMode(): boolean {
  return testBrowserMode ?? (IS_BROWSER && !IS_NODE_RUNTIME)
}

async function loadBrowserCanvasKit(locateFile: (file: string) => string): Promise<CanvasKit> {
  const initOptions: CanvasKitInitOptions = { locateFile }
  if (testFactory) return testFactory(initOptions, 'browser')
  const { default: CanvasKitInit } = await import('canvaskit-wasm')
  return CanvasKitInit(initOptions)
}

async function loadNodeCanvasKit(): Promise<CanvasKit> {
  const nodeFullModule = 'canvaskit-wasm/full'
  const nodePathModule = 'node:path'
  const nodeUrlModule = 'node:url'
  const [{ dirname, join }, { fileURLToPath }] = await Promise.all([
    import(/* @vite-ignore */ nodePathModule) as Promise<typeof import('node:path')>,
    import(/* @vite-ignore */ nodeUrlModule) as Promise<typeof import('node:url')>
  ])
  const binDir = dirname(fileURLToPath(import.meta.resolve(nodeFullModule)))
  const initOptions: CanvasKitInitOptions = {
    locateFile: (file: string) => join(binDir, file)
  }
  if (testFactory) return testFactory(initOptions, 'node')
  const { default: CanvasKitInit } = (await import(/* @vite-ignore */ nodeFullModule)) as {
    default: (opts?: CanvasKitInitOptions) => Promise<CanvasKit>
  }
  return CanvasKitInit(initOptions)
}

const DEFAULT_BROWSER_LOCATE_FILE = (file: string): string => `/studio/${file}`

export function getCanvasKit(options?: CanvasKitOptions): Promise<CanvasKit> {
  if (isBrowserMode()) {
    if (browserCanvasKitPromise) return browserCanvasKitPromise
    const locateFile = options?.locateFile ?? DEFAULT_BROWSER_LOCATE_FILE
    const pending = loadBrowserCanvasKit(locateFile).catch((error: unknown) => {
      if (browserCanvasKitPromise === pending) browserCanvasKitPromise = null
      throw error
    })
    browserCanvasKitPromise = pending
    return pending
  }

  if (nodeCanvasKitPromise) return nodeCanvasKitPromise
  const pending = loadNodeCanvasKit().catch((error: unknown) => {
    if (nodeCanvasKitPromise === pending) nodeCanvasKitPromise = null
    throw error
  })
  nodeCanvasKitPromise = pending
  return pending
}

export function acquireHeadlessExportLease(): () => void {
  const generation = exportLeaseGeneration
  let released = false
  activeExportLeases += 1
  return () => {
    if (released || generation !== exportLeaseGeneration) return
    released = true
    activeExportLeases = Math.max(0, activeExportLeases - 1)
    if (activeExportLeases === 0 && zeroExportLeaseWaiters.length > 0) {
      const waiters = zeroExportLeaseWaiters.splice(0)
      for (const resolve of waiters) resolve()
    }
  }
}

export function activeHeadlessExportLeaseCount(): number {
  return activeExportLeases
}

export function waitForZeroHeadlessExportLeases(): Promise<void> {
  if (activeExportLeases === 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    zeroExportLeaseWaiters.push(resolve)
  })
}

export function __setCanvasKitFactoryForTests(
  factory: CanvasKitFactory | null,
  options?: { isBrowser?: boolean }
): void {
  testFactory = factory
  testBrowserMode = options?.isBrowser ?? null
}

export function __resetCanvasKitForTests(): void {
  browserCanvasKitPromise = null
  nodeCanvasKitPromise = null
  testFactory = null
  testBrowserMode = null
  exportLeaseGeneration += 1
  activeExportLeases = 0
  const waiters = zeroExportLeaseWaiters.splice(0)
  for (const resolve of waiters) resolve()
}
