/**
 * 容量与长度的唯一事实源。
 *
 * 规则（见 dev/docs/specs/responsibility-and-errors.md R2）：
 * - 协议 Schema 不写这些数字，只做类型/结构校验；
 * - 应用层用这里的常量做"业务容量"判断，返回 LIMIT_EXCEEDED；
 * - 领域层在自己职责内（尺寸、图层数、调色板）直接使用同一组常量。
 *
 * 任何新增限制都加在这里，禁止在别处写字面量。
 */

/** 标识符长度上限（documentId / operationId / layerId / planId / taskId / nodeId）。 */
export const MAX_ID_LENGTH = 64

/** 名称长度上限（图层名、调色板条目别名、语义节点名）。 */
export const MAX_NAME_LENGTH = 64

/** 长文本长度上限（计划目标、步骤标题、错误消息截断）。 */
export const MAX_TEXT_LENGTH = 512

/** 画布最小边长（像素）。 */
export const MIN_DOCUMENT_DIMENSION = 1

/** 画布最大边长（像素）。 */
export const MAX_DOCUMENT_DIMENSION = 512

/** 图层数上限。 */
export const MAX_LAYERS = 16

/** 调色板条目上限。 */
export const MAX_PALETTE_ENTRIES = 256

/** 笔尖边长上限（像素）。 */
export const MAX_BRUSH_SIZE = 16

/** 计划步骤上限。 */
export const MAX_PLAN_STEPS = 32

/* ------------------------------------------------------------------ *
 * 观察与交互限制。
 * 这些不是"文档容量"，但同样只能在这里定义：应用层用来判断 LIMIT_EXCEEDED，
 * 协议层用来声明 get_capabilities 的返回值。
 * ------------------------------------------------------------------ */

/** 一次观察最多请求的尺度数量。 */
export const MAX_SCALES = 3

/** 感知树深度上限。 */
export const MAX_TREE_DEPTH = 12

/** 感知树默认深度。 */
export const DEFAULT_TREE_DEPTH = 4

/** 事件分页上限。 */
export const MAX_EVENT_PAGE_SIZE = 200

/** 事件分页默认值。 */
export const DEFAULT_EVENT_PAGE_SIZE = 50

/** 单次响应内联图片的字节上限，超过改为资源链接。 */
export const MAX_INLINE_IMAGE_BYTES = 2_000_000

/** 单次绘制命令的点数上限。 */
export const MAX_POINTS_PER_COMMAND = 4096

/** 编辑权交接的最长等待时间（毫秒）。 */
export const MAX_WAIT_MS = 30_000
