import { importPixelsCommand } from './import.ts'
import { PAINT_COMMANDS } from './paint.ts'
import { manageLayersCommand, managePaletteCommand, manageSemanticNodesCommand } from './structure.ts'
import { HISTORY_COMMANDS } from './undo.ts'
import type { CommandDefinition } from './types.ts'

type RegisteredCommand = CommandDefinition<never>

const COMMANDS: readonly RegisteredCommand[] = [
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
