/* Pixel Agent Studio · 最小可用画布（无构建步骤，直接由 core 提供） */

const TOKEN = window.__PAS_TOKEN__ ?? ''
const api = async (path, options = {}) => {
  const headers = { authorization: `Bearer ${TOKEN}` }
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  const response = await fetch(path, { ...options, headers })
  const text = await response.text()
  const body = text.length > 0 ? JSON.parse(text) : {}
  if (!response.ok) {
    const error = body.error ?? { code: 'HTTP_ERROR', message: `HTTP ${response.status}` }
    throw Object.assign(new Error(error.message ?? error.code), { code: error.code, body })
  }
  return body
}

const state = {
  documentId: null,
  revision: 0,
  doc: null,
  info: null,
  tool: 'brush',
  color: '#ffcd75',
  size: 1,
  mode: 'stroke',
  operationSeq: 0,
  pointer: null,
  lastSeq: 0,
}

const $ = (id) => document.getElementById(id)
const opId = (name) => `${name}_${Date.now().toString(36)}_${(state.operationSeq += 1)}`

function toast(message) {
  const element = $('toast')
  element.textContent = message
  element.hidden = false
  clearTimeout(toast.timer)
  toast.timer = setTimeout(() => {
    element.hidden = true
  }, 3200)
}

/* ---------------------------------------------------------------- 文档 */

async function boot() {
  state.info = await api('/api/info')
  renderStorage()
  const { projects } = await api('/api/projects')
  if (projects.length === 0) {
    await createDocument()
    return
  }
  await openProject(projects[0].projectId)
}

/** 显示持久化与导出位置，避免用户不知道文件落在哪里。 */
function renderStorage() {
  const info = state.info
  if (!info) return
  const element = $('storage')
  element.textContent = `保存于 ${info.dataDir}`
  element.title = `数据目录：${info.dataDir}\n项目：${info.projectsDir}\n导出：${info.exportsDir}`
  const input = $('export-dir')
  input.placeholder = `导出目录（留空= ${info.exportsDir}/<projectId>）`
  input.title = `相对路径以数据目录为基准：${info.dataDir}`
}

/** 切换文档：清掉旧文档的事件游标与时间线，避免第一个事件就报 EVENT_GAP。 */
async function attachDocument(documentId, revision) {
  state.documentId = documentId
  state.revision = revision
  state.lastSeq = 0
  $('timeline').innerHTML = ''
  await refresh()
}

async function openProject(projectId) {
  const opened = await api(`/api/projects/${encodeURIComponent(projectId)}/open`, {
    method: 'POST',
    body: '{}',
  })
  await attachDocument(opened.documentId, opened.revision)
}

async function createDocument() {
  const created = await api('/api/documents', {
    method: 'POST',
    body: JSON.stringify({ width: 64, height: 64 }),
  })
  await attachDocument(created.documentId, created.revision)
  toast(`已新建 ${created.width}×${created.height}（项目 ${created.projectId}）`)
}

async function refresh() {
  if (!state.documentId) return
  const doc = await api(`/api/documents/${state.documentId}`)
  state.doc = doc
  state.revision = doc.revision
  renderStatus()
  renderLayers()
  renderPalette()
  renderPlan()
  renderCanvas()
  void pollEvents()
}

function renderStatus() {
  const doc = state.doc
  $('revision').textContent = `rev ${doc.revision}`
  const lease = doc.lease
  const label = lease.holder === 'user' ? '你正在编辑' : lease.holder === 'agent' ? 'Agent 正在画' : '空闲'
  const element = $('lease')
  element.textContent = label
  element.className = `pill ${lease.holder === 'user' ? 'ok' : lease.state === 'handoff' ? 'warn' : ''}`
  $('saved').textContent = doc.dirty ? '未保存' : `已保存 rev ${doc.persistedRevision}`
  $('saved').className = `pill ${doc.dirty ? 'warn' : 'ok'}`
  $('takeover').disabled = lease.holder === 'user'
  $('release').disabled = lease.holder !== 'user'
}

/* ---------------------------------------------------------------- 画布 */

function renderCanvas() {
  const doc = state.doc
  if (!doc) return
  const canvas = $('canvas')
  canvas.width = doc.width
  canvas.height = doc.height
  canvas.src = `/api/documents/${doc.id}/render.png?scale=1&token=${encodeURIComponent(TOKEN)}&r=${doc.revision}`
  const preview = $('preview')
  preview.width = doc.width
  preview.height = doc.height
  const context = preview.getContext('2d')
  context.clearRect(0, 0, preview.width, preview.height)
}

function toDocumentPoint(event) {
  const canvas = $('canvas')
  const rect = canvas.getBoundingClientRect()
  const x = Math.floor(((event.clientX - rect.left) / rect.width) * canvas.width)
  const y = Math.floor(((event.clientY - rect.top) / rect.height) * canvas.height)
  return {
    x: Math.max(0, Math.min(canvas.width - 1, x)),
    y: Math.max(0, Math.min(canvas.height - 1, y)),
  }
}

async function ensureLease() {
  if (state.doc?.lease?.holder === 'user') return true
  try {
    await api(`/api/documents/${state.documentId}/lease`, {
      method: 'POST',
      body: JSON.stringify({ action: 'takeover', operationId: opId('lease'), baseRevision: state.revision }),
    })
    await refresh()
    toast('已接管编辑权')
    return true
  } catch (error) {
    toast(error.code === 'LEASE_HELD' ? 'Agent 正在执行命令，稍后再接管' : `接管失败：${error.message}`)
    return false
  }
}

async function commit(command, payload) {
  try {
    const result = await api(`/api/documents/${state.documentId}/commands`, {
      method: 'POST',
      body: JSON.stringify({ command, operationId: opId(command), baseRevision: state.revision, payload }),
    })
    if (result.committed) {
      state.revision = result.revision
      await refresh()
    }
    return result
  } catch (error) {
    if (error.code === 'LEASE_HELD' || error.code === 'LEASE_LOST') {
      toast('编辑权不在你手上，请先点「接管」')
    } else if (error.code === 'REVISION_CONFLICT') {
      toast('版本已变化，已为你刷新')
      await refresh()
    } else {
      toast(`${error.code ?? 'ERROR'}：${error.message}`)
    }
    return null
  }
}

/* ---------------------------------------------------------------- 指针 */

function previewShape(from, to) {
  const preview = $('preview')
  const context = preview.getContext('2d')
  context.clearRect(0, 0, preview.width, preview.height)
  context.fillStyle = state.color
  context.globalAlpha = 0.55
  if (state.tool === 'rect') {
    const x = Math.min(from.x, to.x)
    const y = Math.min(from.y, to.y)
    const w = Math.abs(to.x - from.x) + 1
    const h = Math.abs(to.y - from.y) + 1
    if (state.mode === 'fill') context.fillRect(x, y, w, h)
    else {
      context.fillRect(x, y, w, 1)
      context.fillRect(x, y + h - 1, w, 1)
      context.fillRect(x, y, 1, h)
      context.fillRect(x + w - 1, y, 1, h)
    }
  } else if (state.tool === 'line') {
    context.strokeStyle = state.color
    context.lineWidth = state.size
    context.beginPath()
    context.moveTo(from.x + 0.5, from.y + 0.5)
    context.lineTo(to.x + 0.5, to.y + 0.5)
    context.stroke()
  } else {
    context.fillRect(to.x, to.y, state.size, state.size)
  }
  context.globalAlpha = 1
}

function attachPointer() {
  const canvas = $('canvas')
  canvas.addEventListener('contextmenu', (event) => event.preventDefault())
  canvas.addEventListener('pointerdown', async (event) => {
    const point = toDocumentPoint(event)
    if (event.button === 2) {
      pickColor(event)
      return
    }
    if (!(await ensureLease())) return
    state.pointer = { from: point, points: [point] }
    previewShape(point, point)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (!state.pointer) return
    const point = toDocumentPoint(event)
    const last = state.pointer.points[state.pointer.points.length - 1]
    if (last && last.x === point.x && last.y === point.y) return
    state.pointer.points.push(point)
    previewShape(state.pointer.from, point)
  })
  canvas.addEventListener('pointerup', async () => {
    const pointer = state.pointer
    state.pointer = null
    $('preview').getContext('2d').clearRect(0, 0, $('preview').width, $('preview').height)
    if (!pointer) return
    await finishStroke(pointer)
  })
  canvas.addEventListener('pointerleave', () => {
    if (!state.pointer) return
    const pointer = state.pointer
    state.pointer = null
    $('preview').getContext('2d').clearRect(0, 0, $('preview').width, $('preview').height)
    void finishStroke(pointer)
  })
}

async function finishStroke(pointer) {
  const points = pointer.points
  const start = pointer.from
  const end = points[points.length - 1]
  if (state.tool === 'fill') {
    await commit('fill_region', { x: start.x, y: start.y, color: state.color })
    return
  }
  if (state.tool === 'rect' || state.tool === 'ellipse') {
    await commit('draw', {
      tool: state.tool,
      mode: state.mode,
      points: [start, end],
      color: state.color,
    })
    return
  }
  await commit('draw', { tool: state.tool, points, color: state.color, size: state.size })
}

function pickColor(event) {
  const canvas = $('canvas')
  const point = toDocumentPoint(event)
  const probe = document.createElement('canvas')
  probe.width = canvas.width
  probe.height = canvas.height
  probe.getContext('2d').drawImage(canvas, 0, 0)
  const data = probe.getContext('2d').getImageData(point.x, point.y, 1, 1).data
  if (data[3] === 0) return
  state.color = `#${[data[0], data[1], data[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`
  $('color').value = state.color
  toast(`取色 ${state.color}`)
}

/* ---------------------------------------------------------------- 面板 */

const TOOLS = [
  { id: 'brush', icon: '✎', label: '画笔' },
  { id: 'eraser', icon: '⌫', label: '橡皮' },
  { id: 'line', icon: '／', label: '直线' },
  { id: 'rect', icon: '▭', label: '矩形' },
  { id: 'ellipse', icon: '◯', label: '椭圆' },
  { id: 'fill', icon: '◧', label: '填充' },
]

function renderTools() {
  const container = $('tools')
  container.innerHTML = ''
  for (const tool of TOOLS) {
    const button = document.createElement('button')
    button.className = `tool ${state.tool === tool.id ? 'active' : ''}`
    button.textContent = tool.icon
    button.title = tool.label
    button.onclick = () => {
      state.tool = tool.id
      renderTools()
    }
    container.appendChild(button)
  }
  const sizes = $('sizes')
  sizes.innerHTML = ''
  for (const size of [1, 2, 3, 4, 8]) {
    const button = document.createElement('button')
    button.className = `size ${state.size === size ? 'active' : ''}`
    button.textContent = String(size)
    button.onclick = () => {
      state.size = size
      renderTools()
    }
    sizes.appendChild(button)
  }
  const modes = $('modes')
  modes.innerHTML = ''
  for (const mode of ['stroke', 'fill']) {
    const button = document.createElement('button')
    button.className = `size ${state.mode === mode ? 'active' : ''}`
    button.textContent = mode === 'stroke' ? '描边' : '实心'
    button.onclick = () => {
      state.mode = mode
      renderTools()
    }
    modes.appendChild(button)
  }
}

function renderLayers() {
  const container = $('layers')
  container.innerHTML = ''
  const layers = [...state.doc.layers].reverse()
  for (const layer of layers) {
    const row = document.createElement('div')
    row.className = `layer ${layer.active ? 'active' : ''}`
    const eye = document.createElement('span')
    eye.className = 'eye'
    eye.textContent = layer.visible ? '◉' : '◌'
    eye.onclick = async (event) => {
      event.stopPropagation()
      await commit('manage_layers', { action: 'set-visible', layerId: layer.id, visible: !layer.visible })
    }
    const name = document.createElement('span')
    name.className = 'name'
    name.textContent = layer.name
    row.append(eye, name)
    row.onclick = async () => {
      if (!(await ensureLease())) return
      await commit('manage_layers', { action: 'set-active', layerId: layer.id })
    }
    container.appendChild(row)
  }
}

function renderPalette() {
  const container = $('palette')
  container.innerHTML = ''
  const entries = state.doc.palette.entries
  for (const entry of entries) {
    const swatch = document.createElement('div')
    swatch.className = `swatch ${entry.color.slice(0, 7).toLowerCase() === state.color.toLowerCase() ? 'active' : ''}`
    swatch.style.background = entry.color.slice(0, 7)
    swatch.title = `${entry.name} ${entry.color}`
    swatch.onclick = () => {
      state.color = entry.color.slice(0, 7)
      $('color').value = state.color
      renderPalette()
    }
    container.appendChild(swatch)
  }
}

function renderPlan() {
  const container = $('plan')
  const plan = state.doc.plan
  if (!plan) {
    container.textContent = '暂无计划'
    return
  }
  container.innerHTML = ''
  for (const step of plan.steps) {
    const row = document.createElement('div')
    row.className = `step ${step.status}`
    row.textContent = `${step.title}`
    container.appendChild(row)
  }
}

async function pollEvents() {
  if (!state.documentId) return
  try {
    const page = await api(`/api/documents/${state.documentId}/events?afterSeq=${state.lastSeq}&limit=20`)
    if (page.gap) {
      state.lastSeq = page.nextSeq
      $('timeline').innerHTML = ''
      return
    }
    const container = $('timeline')
    for (const event of page.events) {
      const row = document.createElement('div')
      row.className = `event ${event.type === 'document.changed' ? (event.actor ?? 'user') : ''}`
      row.textContent = describeEvent(event)
      container.prepend(row)
      while (container.children.length > 40) container.lastChild?.remove()
    }
    state.lastSeq = page.nextSeq
  } catch {
    /* 断线时不打断绘画 */
  }
}

function describeEvent(event) {
  switch (event.type) {
    case 'document.changed':
      return `${event.actor === 'agent' ? 'Agent' : '用户'} 修改 rev ${event.revision}`
    case 'selection.changed':
      return event.bounds ? `选区 ${event.bounds.width}×${event.bounds.height}` : '清除选区'
    case 'lease.changed':
      return `编辑权 → ${event.holder}（${event.reason ?? 'changed'}）`
    case 'plan.changed':
      return `计划步骤 ${event.stepId ?? '-'} → ${event.status}`
    case 'task.updated':
      return `任务 ${event.status}（${event.completedCommands} 条命令）`
    case 'persistence.changed':
      return event.error ? `保存失败：${event.error.code}` : `已保存 rev ${event.persistedRevision}`
    default:
      return event.type
  }
}

/* ---------------------------------------------------------------- 事件绑定 */

function bind() {
  $('color').addEventListener('input', (event) => {
    state.color = event.target.value
    renderPalette()
  })
  $('save').onclick = async () => {
    try {
      await api(`/api/documents/${state.documentId}/save`, { method: 'POST', body: '{}' })
      await refresh()
      toast('已保存')
    } catch (error) {
      toast(`保存失败：${error.message}`)
    }
  }
  $('takeover').onclick = () => void ensureLease()
  $('release').onclick = async () => {
    try {
      await api(`/api/documents/${state.documentId}/lease`, {
        method: 'POST',
        body: JSON.stringify({ action: 'release', operationId: opId('release'), baseRevision: state.revision }),
      })
      await refresh()
      toast('已交还编辑权')
    } catch (error) {
      toast(`交还失败：${error.message}`)
    }
  }
  $('create').onclick = () => void createDocument()
  $('open').onclick = async () => {
    try {
      const { projects } = await api('/api/projects')
      if (projects.length === 0) {
        toast('还没有项目')
        return
      }
      await openProject(projects[0].projectId)
      toast(`已打开 ${projects[0].projectId}`)
    } catch (error) {
      toast(`打开失败：${error.message}`)
    }
  }
  $('import').onclick = () => $('import-file').click()
  $('import-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !state.documentId) return
    if (!(await ensureLease())) return
    try {
      const buffer = await file.arrayBuffer()
      const fit = $('import-fit').value
      const response = await fetch(`/api/documents/${state.documentId}/import?baseRevision=${state.revision}&fit=${fit}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'image/png' },
        body: buffer,
      })
      const result = await response.json()
      if (!response.ok || result.ok === false) throw new Error(result.error?.message ?? result.message ?? 'import failed')
      await refresh()
      toast(`已导入 ${file.name}`)
    } catch (error) {
      toast(`导入失败：${error.message}`)
    }
  })

  $('export').onclick = async () => {
    if (!state.documentId) return
    try {
      const body = JSON.stringify({ directory: $('export-dir').value.trim() || undefined })
      const result = await api(`/api/documents/${state.documentId}/export`, { method: 'POST', body })
      toast(`已导出：${result.file}`)
    } catch (error) {
      toast(`导出失败：${error.message}`)
    }
  }

  $('add-layer').onclick = async () => {
    if (!(await ensureLease())) return
    await commit('manage_layers', { action: 'add' })
  }
  $('remove-layer').onclick = async () => {
    if (!(await ensureLease())) return
    const active = state.doc.layers.find((layer) => layer.active)
    if (!active) return
    await commit('manage_layers', { action: 'remove', layerId: active.id })
  }
  window.addEventListener('keydown', (event) => {
    if (event.target instanceof HTMLInputElement) return
    const map = { b: 'brush', e: 'eraser', l: 'line', r: 'rect', o: 'ellipse', g: 'fill' }
    const tool = map[event.key.toLowerCase()]
    if (tool) {
      state.tool = tool
      renderTools()
    }
  })
  setInterval(() => void pollEvents(), 2000)
  setInterval(() => {
    if (state.documentId) void api(`/api/documents/${state.documentId}`).then((doc) => {
      if (doc.revision !== state.revision) {
        // Agent 改动了画布：刷新状态与预览，但绝不重放本地未提交输入。
        state.doc = doc
        state.revision = doc.revision
        renderStatus()
        renderLayers()
        renderPlan()
        renderCanvas()
      }
    }).catch(() => undefined)
  }, 1500)
}

renderTools()
attachPointer()
bind()
void boot().catch((error) => toast(`启动失败：${error.message}`))
