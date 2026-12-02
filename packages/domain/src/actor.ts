/** 操作来源。actor 由连接身份决定，客户端 payload 不能伪造（开发文档 4.1）。 */
export type ActorKind = 'user' | 'agent' | 'system'

export interface ActorIdentity {
  readonly kind: ActorKind
  /** 稳定标识：user 为会话 ID，agent 为 MCP 连接 ID，system 为内部组件名。 */
  readonly id: string
}

export const SYSTEM_ACTOR: ActorIdentity = { kind: 'system', id: 'system' }

export function actor(kind: ActorKind, id: string): ActorIdentity {
  return { kind, id }
}
