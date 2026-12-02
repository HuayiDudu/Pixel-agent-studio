/**
 * MCP over HTTP 冒烟脚本（真实传输，不经过内存管道）。
 *
 * 用法：
 *   PAS_URL=http://127.0.0.1:38127/mcp PAS_TOKEN=... PAS_EXPORT_DIR=/tmp/pas-smoke node tools/smoke-mcp-http.mjs
 *
 * 本版本不持久化文档：PAS_EXPORT_DIR 是唯一保留画面的方式，必须提供。
 */
import { writeFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const url = process.env.PAS_URL ?? 'http://127.0.0.1:38127/mcp'
const token = process.env.PAS_TOKEN ?? ''
const exportDir = process.env.PAS_EXPORT_DIR ?? ''
if (!token) {
  console.error('缺少 PAS_TOKEN')
  process.exit(1)
}
if (!exportDir) {
  console.error('缺少 PAS_EXPORT_DIR（当前版本导出必须给目录）')
  process.exit(1)
}

const transport = new StreamableHTTPClientTransport(new URL(url), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
})
const client = new Client({ name: 'pas-smoke', version: '0.0.0' })
await client.connect(transport)

const listed = await client.listTools()
console.log(`tools: ${listed.tools.length}`)

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args })
  if (result.isError) {
    const text = result.content?.find((block) => block.type === 'text')?.text ?? '{}'
    throw new Error(`${name} 失败：${text}`)
  }
  return result
}

const created = await call('create_document', { operationId: 'smoke_create', width: 32, height: 32 })
const documentId = created.structuredContent.documentId
console.log(`document: ${documentId}`)

await call('acquire_edit_control', { documentId, operationId: 'smoke_acquire', baseRevision: 0 })
const draws = [
  { operationId: 'smoke_sky', baseRevision: 0, tool: 'rect', mode: 'fill', points: [{ x: 0, y: 0 }, { x: 31, y: 12 }], color: '#0d122a' },
  { operationId: 'smoke_wall', baseRevision: 1, tool: 'rect', mode: 'fill', points: [{ x: 8, y: 14 }, { x: 23, y: 27 }], color: '#ab5236' },
  { operationId: 'smoke_roof', baseRevision: 2, tool: 'line', points: [{ x: 4, y: 14 }, { x: 15, y: 4 }, { x: 27, y: 14 }], color: '#ef7d57' },
  { operationId: 'smoke_window', baseRevision: 3, tool: 'rect', mode: 'stroke', points: [{ x: 12, y: 18 }, { x: 19, y: 23 }], color: '#ffcd75' },
]
for (const draw of draws) {
  const result = await call('draw', { documentId, ...draw })
  console.log(`  ${draw.operationId}: revision=${result.structuredContent.revision}`)
}

const observed = await call('get_observation', { documentId, scales: [1, 'fit'] })
const payload = observed.structuredContent
const imageBlocks = (observed.content ?? []).filter((block) => block.type === 'image')
console.log(`observation: revision=${payload.revision} views=${payload.views.length} images=${imageBlocks.length}`)
for (const view of payload.views) {
  console.log(`  scale=${view.scale} bounds=${JSON.stringify(view.bounds)} bytes=${view.bytes}`)
}

const exported = await call('export_png', { documentId, directory: exportDir })
console.log(`export: ${exported.structuredContent.resourceUri} bytes=${exported.structuredContent.bytes} dir=${exportDir}`)

const resource = await client.readResource({ uri: exported.structuredContent.resourceUri })
const blob = resource.contents?.[0]?.blob
if (!blob) throw new Error('resources/read 没有返回 blob')
if (process.env.PAS_PNG_OUT) {
  await writeFile(process.env.PAS_PNG_OUT, Buffer.from(blob, 'base64'))
  console.log(`png written: ${process.env.PAS_PNG_OUT}`)
}

await client.close()
console.log('smoke ok（文档仅内存；PNG 已写到 PAS_EXPORT_DIR）')
