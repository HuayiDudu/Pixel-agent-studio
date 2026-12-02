import type { ActorIdentity } from '@pas/domain'
import type { DocumentService } from '@pas/application'

/**
 * L1 边界可注入的宿主钩子。
 *
 * 这些能力依赖 A1/A2 适配器（项目文件、PNG 导入导出），不应由 L1 直接 import；
 * 组合根（apps/core）负责实现并注入。缺省实现返回明确的"不可用"错误，不假装成功。
 */
export interface McpHostHooks {
  openProject?(projectId: string): Promise<{ documentId: string; revision: number }>
  /** 创建文档并落到独立项目目录（组合根实现；缺省时退回服务层的纯内存创建）。 */
  createDocument?(input: {
    operationId: string
    width: number
    height: number
    background?: number
    palette?: readonly number[]
    layerName?: string
    projectId?: string
    actor: ActorIdentity
  }): Promise<{ documentId: string; revision: number; width: number; height: number }>
  /** 仅负责把 PNG 落盘；资源 URI 与字节由 L1 的视图缓存统一生成。 */
  writeExport?(documentId: string, revision: number, png: Uint8Array): Promise<{ file?: string }>

}

export interface VisualCapability {
  readonly mode: 'image+structure' | 'structured-fallback'
  readonly supported: boolean
  readonly reason?: string
}

export interface McpServerOptions {
  /** 连接身份：actor 由 L1 决定，不从 payload 读（AC-13）。 */
  readonly actorId?: string
  readonly visual?: VisualCapability
  readonly host?: { readonly name?: string; readonly version?: string; readonly attachmentsEnabled?: boolean }
  readonly hooks?: McpHostHooks
  /** 单次响应的内联图片总字节上限，超过改为资源链接。 */
  readonly maxInlineBytes?: number
  /** 缓存视图数量。 */
  readonly viewCacheSize?: number
}

export interface McpRuntime {
  readonly service: DocumentService
  readonly options: McpServerOptions
  readonly actor: ActorIdentity
}

export const DEFAULT_ACTOR_ID = 'mcp-client'
