/**
 * L1 边界可注入的宿主钩子。
 *
 * 当前版本不持久化文档：创建与观察都在服务层内存里完成，
 * 唯一需要组合根实现的能力是"把导出的 PNG 写到调用方指定的目录"。
 */
export interface McpHostHooks {
  /** 把 PNG 写到 directory（绝对路径，或相对核心进程 cwd）。返回实际文件路径用于日志。 */
  writeExport?(documentId: string, revision: number, png: Uint8Array, directory: string): Promise<{ file?: string }>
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

export const DEFAULT_ACTOR_ID = 'mcp-client'
