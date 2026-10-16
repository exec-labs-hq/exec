import { beforeAll, describe, expect, test } from 'bun:test'

import { expectDefined } from '#core-tests/helpers/assert'
import { inflateSync, unzipSync } from 'fflate'

import { exportFigFile, figFormat, initCodec, SceneGraph } from '@exec-studio/core'
import { parseFigKiwiContainer } from '@exec-studio/kiwi/fig/parse'
import { ByteBuffer, compileSchema, decodeBinarySchema } from '@exec-studio/kiwi/schema-runtime'
import type { GUID } from '@exec-studio/scene-graph/primitives'
import { createProjectDoc, createProjectGraph } from '@exec-studio/sync'

const FIG_GUID_SIGN_BITS = 0x8000000080000000n
const MAX_FIG_IMPORT_SESSION_ID = 0xfffff

function isFigmaSceneGraphValidGuid(guid: GUID): boolean {
  const packed = (BigInt(guid.localID >>> 0) << 32n) | BigInt(guid.sessionID >>> 0)
  return (packed & FIG_GUID_SIGN_BITS) === 0n
}

function collectAllGuids(value: unknown, path = '', out: Array<{ path: string; guid: GUID }> = []) {
  if (!value || typeof value !== 'object') return out
  const record = value as Record<string, unknown>
  if (typeof record.sessionID === 'number' && typeof record.localID === 'number') {
    out.push({
      path,
      guid: { sessionID: record.sessionID, localID: record.localID }
    })
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectAllGuids(item, `${path}[${index}]`, out))
  } else {
    for (const [key, child] of Object.entries(record)) {
      collectAllGuids(child, path ? `${path}.${key}` : key, out)
    }
  }
  return out
}

function decodeExportedArchive(figBytes: Uint8Array) {
  const archive = unzipSync(figBytes)
  const canvas = expectDefined(archive['canvas.fig'], 'canvas.fig')
  const metaRaw = expectDefined(archive['meta.json'], 'meta.json')
  const meta = JSON.parse(new TextDecoder().decode(metaRaw)) as Record<string, unknown>
  const container = expectDefined(parseFigKiwiContainer(canvas), 'kiwi container')
  const schema = decodeBinarySchema(new ByteBuffer(inflateSync(container.schemaDeflated)))
  const decode = expectDefined(compileSchema(schema).decodeMessage, 'decodeMessage')
  const message = decode(container.dataRaw) as {
    nodeChanges?: Array<Record<string, unknown> & { guid?: GUID; type?: string; name?: string }>
  }
  return {
    meta,
    nodeChanges: expectDefined(message.nodeChanges, 'nodeChanges')
  }
}

beforeAll(async () => {
  await initCodec()
})

describe('Figma .fig import compatibility (upnode checkpoint & FGSceneGraph::GUID::isValid)', () => {
  test('normalizes legacy uint32 random session IDs (> INT32_MAX) and emits valid meta.json client_meta', async () => {
    // Reproduce the exact ID pattern from verdant.fig where random uint32 session IDs
    // exceeded 0x7fffffff (2,147,483,647) across pages, variable collections, modes,
    // variables, and bound layers.
    const graph = new SceneGraph()
    const defaultPage = graph.getPages()[0]
    const page = graph.createNodeWithId('3496805718:2', 'CANVAS', graph.rootId, {
      name: 'Page 1'
    })
    graph.deleteNode(defaultPage.id)

    graph.addCollection({
      id: '3753573010:3',
      name: 'Canvas variables',
      modes: [{ modeId: '3753573010:4', name: 'Mode 1' }],
      defaultModeId: '3753573010:4',
      variableIds: ['3753573010:5', '2962021478:3']
    })
    graph.addVariable({
      id: '3753573010:5',
      name: 'bg',
      type: 'COLOR',
      collectionId: '3753573010:3',
      valuesByMode: { '3753573010:4': { r: 0.97, g: 0.97, b: 0.93, a: 1 } },
      description: '',
      hiddenFromPublishing: false
    })
    graph.addVariable({
      id: '2962021478:3',
      name: 'text',
      type: 'COLOR',
      collectionId: '3753573010:3',
      valuesByMode: { '3753573010:4': { r: 0.13, g: 0.23, b: 0.17, a: 1 } },
      description: '',
      hiddenFromPublishing: false
    })

    const home = graph.createNodeWithId('2691112170:3', 'FRAME', page.id, {
      name: 'Verdant · Home',
      x: 0,
      y: 0,
      width: 390,
      height: 844,
      fills: [{ type: 'SOLID', color: { r: 0.97, g: 0.97, b: 0.93, a: 1 }, opacity: 1, visible: true }]
    })
    graph.bindVariable(home.id, 'fills/0/color', '3753573010:5')

    const heading = graph.createNodeWithId('3778879915:8', 'TEXT', home.id, {
      name: 'Hero heading',
      text: 'Keep every leaf thriving.',
      x: 24,
      y: 48,
      width: 300,
      height: 40,
      fills: [{ type: 'SOLID', color: { r: 0.13, g: 0.23, b: 0.17, a: 1 }, opacity: 1, visible: true }]
    })
    graph.bindVariable(heading.id, 'fills/0/color', '2962021478:3')

    const exported = new Uint8Array(await exportFigFile(graph))
    const { meta, nodeChanges } = decodeExportedArchive(exported)

    // 1. Every GUID in the decoded Kiwi message must pass Figma C++ FGSceneGraph::GUID::isValid()
    //    ((localID << 32 | sessionID) & 0x8000000080000000 == 0) and keep a compact sessionID.
    const guids = collectAllGuids(nodeChanges)
    expect(guids.length).toBeGreaterThan(0)
    for (const { path, guid } of guids) {
      if (guid.sessionID === 0xffffffff && guid.localID === 0xffffffff) continue
      expect([path, isFigmaSceneGraphValidGuid(guid)]).toEqual([path, true])
      expect(guid.sessionID).toBeLessThanOrEqual(MAX_FIG_IMPORT_SESSION_ID)
    }

    // 2. Figma import.worker.js computes max_session_id for POST /api/upnode/checkpoint?st=import.
    let maxSessionID = 0
    for (const nc of nodeChanges) {
      if (nc.guid && nc.guid.sessionID !== 0xffffffff) {
        maxSessionID = Math.max(maxSessionID, nc.guid.sessionID)
      }
    }
    expect(maxSessionID).toBeLessThanOrEqual(MAX_FIG_IMPORT_SESSION_ID)

    // 3. Internal Only Canvas must have visible: false so Figma does not treat it as a visible page.
    const internalCanvas = expectDefined(
      nodeChanges.find((nc) => nc.type === 'CANVAS' && nc.internalOnly === true),
      'Internal Only Canvas'
    )
    expect(internalCanvas.visible).toBe(false)

    // 4. meta.json must include client_meta, file_name, developer_related_links, and exported_at.
    expect(meta).toMatchObject({
      client_meta: {
        background_color: {
          r: expect.any(Number),
          g: expect.any(Number),
          b: expect.any(Number),
          a: expect.any(Number)
        },
        thumbnail_size: {
          width: expect.any(Number),
          height: expect.any(Number)
        },
        render_coordinates: {
          x: 0,
          y: 0,
          width: 390,
          height: 844
        }
      },
      file_name: expect.any(String),
      developer_related_links: [],
      exported_at: expect.any(String)
    })

    // 5. Selection export (figFormat.exportContent) also normalizes GUIDs and emits valid meta.json.
    const selectionResult = await expectDefined(figFormat.exportContent, 'exportContent')({
      graph,
      target: { scope: 'selection', pageId: page.id, nodeIds: [home.id] }
    })
    const selectionArchive = decodeExportedArchive(new Uint8Array(selectionResult.data as Uint8Array))
    for (const { path, guid } of collectAllGuids(selectionArchive.nodeChanges)) {
      if (guid.sessionID === 0xffffffff && guid.localID === 0xffffffff) continue
      expect([path, isFigmaSceneGraphValidGuid(guid)]).toEqual([path, true])
      expect(guid.sessionID).toBeLessThanOrEqual(MAX_FIG_IMPORT_SESSION_ID)
    }
    expect(selectionArchive.meta).toMatchObject({
      client_meta: {
        background_color: expect.any(Object),
        thumbnail_size: { width: 1, height: 1 },
        render_coordinates: { x: 0, y: 0, width: 390, height: 844 }
      },
      file_name: expect.any(String),
      developer_related_links: [],
      exported_at: expect.any(String)
    })
  })

  test('createProjectGraph mints compact positive session IDs within Figma limits', () => {
    for (let i = 0; i < 32; i++) {
      const project = createProjectDoc({ id: `cp_${i}`, title: 'Test' })
      const graph = createProjectGraph(project)
      const [sessionStr, localStr] = graph.rootId.split(':')
      const sessionID = Number(sessionStr)
      const localID = Number(localStr)
      expect(sessionID).toBeGreaterThanOrEqual(1)
      expect(sessionID).toBeLessThanOrEqual(MAX_FIG_IMPORT_SESSION_ID)
      expect(isFigmaSceneGraphValidGuid({ sessionID, localID })).toBe(true)
    }
  })
})
