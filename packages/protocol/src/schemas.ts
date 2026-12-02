import { z } from 'zod'
import { ERROR_CODES, MAX_ID_LENGTH } from '@pas/domain'

/** 公共信封字段（开发文档 4.1）。写工具必须以扁平参数携带这三项。 */
export const documentIdSchema = z.string().min(1).max(MAX_ID_LENGTH)
export const operationIdSchema = z.string().min(1).max(MAX_ID_LENGTH)
export const revisionSchema = z.number().int().min(0)

export const boundsSchema = z.object({
  x: z.number().int().min(0).describe('左边界，像素坐标'),
  y: z.number().int().min(0).describe('上边界，像素坐标'),
  width: z.number().int().min(1).describe('宽度（像素）'),
  height: z.number().int().min(1).describe('高度（像素）'),
})

export const rgbaSchema = z.object({
  r: z.number().int().min(0).max(255),
  g: z.number().int().min(0).max(255),
  b: z.number().int().min(0).max(255),
  a: z.number().int().min(0).max(255),
})

export const hexColorSchema = z
  .string()
  .regex(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/, '必须是 #rgb / #rrggbb / #rrggbbaa')

export const colorSchema = z.union([rgbaSchema, hexColorSchema]).describe('RGBA8 颜色或十六进制串')

export const pointSchema = z.object({
  x: z.number().int().describe('文档内整数坐标，可以越界，越界部分被裁剪'),
  y: z.number().int(),
})

export const errorCodeSchema = z.enum(ERROR_CODES)

export const machineErrorSchema = z.object({
  code: errorCodeSchema,
  message: z.string(),
  details: z.record(z.unknown()).optional(),
  retryable: z.boolean().optional(),
})

export const actorSchema = z.object({
  kind: z.enum(['user', 'agent', 'system']),
  id: z.string().min(1).max(MAX_ID_LENGTH),
})

export const commandResultSchema = z.object({
  ok: z.boolean(),
  documentId: documentIdSchema,
  operationId: operationIdSchema,
  committed: z.boolean().describe('true 表示命令已提交；false 表示未生效，可用同一 operationId 安全重试'),
  baseRevision: revisionSchema.optional(),
  revision: revisionSchema.optional(),
  changedBounds: z.array(boundsSchema).optional(),
  error: machineErrorSchema.optional(),
})

export const emptyResultSchema = z.object({})

export type BoundsDto = z.infer<typeof boundsSchema>
export type PointDto = z.infer<typeof pointSchema>
export type ColorDto = z.infer<typeof colorSchema>
export type CommandResultDto = z.infer<typeof commandResultSchema>
export type MachineErrorDto = z.infer<typeof machineErrorSchema>
