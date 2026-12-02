import { importPixelsCommand } from './import.ts'
import { PAINT_COMMANDS } from './paint.ts'
import { manageLayersCommand, managePaletteCommand, manageSemanticNodesCommand } from './structure.ts'
import { HISTORY_COMMANDS } from './undo.ts'
import type { CommandDefinition, CommandExecution } from './types.ts'

/**
 * 命令注册表：`tool 名 → 处理器`。
 *
 * 这是 L3 内部唯一需要"字符串」的地方；工具名与 protocol 的 `tool.name` 对齐，
 * 但不 import protocol（分层规则）。M3 的契约测试会断言两边名字集合一致。
 */
export type CommandHandlerFn = (context: unknown, payload: unknown) => CommandExecution

export type RegisteredCommand = CommandDefinition<never>

export const COMMANDS: readonly RegisteredCommand[] = [
  ...PAINT_COMMANDS,
  importPixelsCommand,
  manageLayersCommand,
  managePaletteCommand,
  manageSemanticNodesCommand,
  ...HISTORY_COMMANDS,
] as unknown as readonly RegisteredCommand[]

export type CommandRegistry = ReadonlyMap<string, RegisteredCommand>

export function buildCommandRegistry(
  definitions: readonly RegisteredCommand[] = COMMANDS,
): CommandRegistry {
  const registry = new Map<string, RegisteredCommand>()
  for (const definition of definitions) {
    if (registry.has(definition.tool)) {
      throw new Error(`命令重复注册：${definition.tool}`)
    }
    registry.set(definition.tool, definition)
  }
  return registry
}

export function findCommand(registry: CommandRegistry, tool: string): RegisteredCommand | undefined {
  return registry.get(tool)
}
