import { zodToJsonSchema } from 'zod-to-json-schema'
import { TOOLS, type ToolDefinition } from './tools.ts'

export interface ToolJsonSchemas {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly kind: ToolDefinition['kind']
  readonly inputSchema: Record<string, unknown>
  readonly outputSchema: Record<string, unknown>
}

const JSON_SCHEMA_OPTIONS = {
  $refStrategy: 'none',
  target: 'jsonSchema7',
} as const

function toJson(schema: ToolDefinition['input']): Record<string, unknown> {
  const json = zodToJsonSchema(schema, { ...JSON_SCHEMA_OPTIONS }) as Record<string, unknown>
  // zod-to-json-schema 会带 $schema 与 definitions 包装，MCP 只需要裸 schema。
  delete json.$schema
  return json
}

/** 生成 MCP tools/list 需要的 JSON Schema，顺序与 TOOLS 一致（快照稳定）。 */
export function buildToolJsonSchemas(): ToolJsonSchemas[] {
  return TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    kind: tool.kind,
    inputSchema: toJson(tool.input),
    outputSchema: toJson(tool.output),
  }))
}

/** 资源 URI 白名单格式（开发文档 6.2）。 */
export const RESOURCE_URI_PATTERN =
  /^pixel-art:\/\/documents\/([A-Za-z0-9_-]{1,64})\/revisions\/(\d+)\/(views|exports)\/([A-Za-z0-9_-]{1,128})$/

export function isResourceUri(value: string): boolean {
  return RESOURCE_URI_PATTERN.test(value)
}

export function viewResourceUri(documentId: string, revision: number, viewKey: string): string {
  return `pixel-art://documents/${documentId}/revisions/${revision}/views/${viewKey}`
}

export function exportResourceUri(documentId: string, revision: number, exportId: string): string {
  return `pixel-art://documents/${documentId}/revisions/${revision}/exports/${exportId}`
}
