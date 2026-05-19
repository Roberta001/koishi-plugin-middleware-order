<template>
  <div class="page-container">
    <k-card class="mw-card">
      <template #header>
        <div class="mw-header">
          <div class="mw-title">中间件排序 (Middleware Order)</div>
          <div class="mw-subtitle">
            调整 app.$processor._hooks 的执行顺序。锁定的项目无法移动。保存后立即生效。
          </div>
        </div>
      </template>

      <div class="mw-toolbar">
        <k-button @click="scan" :disabled="busy">重新扫描</k-button>
        <k-button @click="applyAndSave" :disabled="busy || !dirty">应用并保存</k-button>
        <k-button @click="reset" :disabled="busy">重置（删除保存）</k-button>
        <span class="mw-status" v-if="state">
          <span>前置锁定数: {{ state.lockFirstN }}</span>
          <span v-if="dirty" class="status-unsaved">· 未保存</span>
        </span>
      </div>

      <div v-if="!state" class="mw-loading">加载中...</div>

      <template v-else>
        <div v-if="state.missing?.length" class="mw-warn">
          <div class="mw-warn-title">⚠ 检测到已移除的中间件 ID (将自动清理)：</div>
          <ul class="mw-warn-list">
            <li v-for="id in state.missing" :key="id">{{ id }}</li>
          </ul>
        </div>

        <div class="mw-list">
          <div
            v-for="(item, idx) in localItems"
            :key="item.id"
            class="mw-row"
            :class="{ locked: item.locked, dragging: idx === dragIndex, expanded: item.expanded }"
            :draggable="!item.locked"
            @dragstart="onDragStart(idx, $event)"
            @dragover="onDragOver(idx, $event)"
            @drop="onDrop(idx, $event)"
            @dragend="onDragEnd"
          >
            <!-- 拖拽手柄 -->
            <div class="mw-handle" :title="item.locked ? '已锁定 (位于前置锁定区)' : '按住拖拽调整顺序'">
              <span v-if="item.locked" class="icon-lock">🔒</span>
              <span v-else class="icon-drag">≡</span>
            </div>

            <div class="mw-main">
              <!-- 第一行：核心信息 -->
              <div class="mw-line-top">
                <span class="mw-index" title="运行时执行顺序">#{{ idx }}</span>
                
                <span class="mw-display" :title="item.displayName">
                  {{ item.displayName }}
                </span>
                
                <!-- 标签组 -->
                <div class="mw-tags">
                  <!-- 范围标签 -->
                  <span 
                    class="mw-tag" 
                    :class="item.isGlobal ? 'tag-global' : 'tag-scoped'"
                    :title="item.isGlobal ? 'Global: 注册在根上下文，影响所有会话' : 'Scoped: 注册在特定上下文，仅影响特定会话'"
                  >
                    {{ item.isGlobal ? '全局' : '局部' }}
                  </span>

                  <!-- 优先级标签 -->
                  <span v-if="item.prepend" class="mw-tag tag-prepend" title="Prepend: 使用 .prepend() 注册，优先级较高">
                    前置
                  </span>

                  <!-- 参数标签 -->
                  <span class="mw-tag tag-info" title="Callback Arguments Count">
                    Args: {{ item.argsCount }}
                  </span>
                </div>
              </div>

              <!-- 第二行：简要来源 -->
              <div class="mw-meta">
                <span v-if="item.owner.pluginName" class="meta-item">
                  插件: <strong>{{ item.owner.pluginName }}</strong>
                </span>
                <span v-if="item.owner.entryId" class="meta-item">
                  ID: {{ item.owner.entryId.slice(0, 6) }}...
                </span>
                <span class="meta-item">RuntimeIndex: {{ item.runtimeIndex }}</span>
              </div>

              <!-- 展开控制与内容 -->
              <div class="mw-details-ctrl">
                <div class="mw-link-btn" @click="toggleExpand(idx)">
                  <span class="toggle-icon">{{ item.expanded ? '▼' : '▶' }}</span>
                  {{ item.expanded ? '收起详情' : '查看源码与详情' }}
                </div>
              </div>

              <div v-if="item.expanded" class="mw-details-panel">
                <div class="details-grid">
                  <div class="d-label">完整 ID</div>
                  <div class="d-value code-font">{{ item.id }}</div>
                  
                  <div class="d-label">所属插件</div>
                  <div class="d-value">{{ item.owner.pluginName || '未知 (Unknown)' }}</div>
                  
                  <div class="d-label">Loader ID</div>
                  <div class="d-value code-font">{{ item.owner.entryId || 'N/A' }}</div>
                  
                  <div class="d-label">函数名</div>
                  <div class="d-value code-font">{{ item.displayName }}</div>
                  
                  <div class="d-label">注册方式</div>
                  <div class="d-value">
                    {{ item.prepend ? 'ctx.middleware(..., true)' : 'ctx.middleware(...)' }}
                    {{ item.isGlobal ? '(Global)' : '(Scoped)' }}
                  </div>
                </div>

                <div class="source-label">源码预览 ({{ item.source.length }} chars):</div>
                <div class="mw-code-block">
                  <pre>{{ item.source }}</pre>
                </div>
              </div>
            </div>

            <!-- 排序按钮 -->
            <div class="mw-actions">
              <k-button size="mini" @click.stop="moveUp(idx)" :disabled="busy || item.locked || idx <= state.lockFirstN" title="上移">↑</k-button>
              <k-button size="mini" @click.stop="moveDown(idx)" :disabled="busy || item.locked || idx >= localItems.length - 1" title="下移">↓</k-button>
            </div>
          </div>
        </div>
      </template>
    </k-card>
  </div>
</template>

<script lang="ts" setup>
import { computed, ref, watch } from 'vue'
import { store, send } from '@koishijs/client'

// 更新类型定义
type MiddlewareItem = {
  id: string
  runtimeIndex: number
  displayName: string
  locked: boolean
  owner: { entryId?: string; pluginName?: string }
  isGlobal: boolean
  prepend: boolean
  argsCount: number
  source: string
  expanded?: boolean // 前端状态
}

type MiddlewareOrderState = {
  revision: number
  lockFirstN: number
  file: string
  savedOrder: string[]
  items: MiddlewareItem[]
  missing: string[]
  lastSavedAt?: number
}

const state = computed<MiddlewareOrderState | undefined>(() => (store as any).middlewareOrder)

const localItems = ref<MiddlewareItem[]>([])
const dirty = ref(false)
const busy = ref(false)
const dragIndex = ref<number | null>(null)

function syncFromStore() {
  if (!state.value) return
  // 合并状态，尽量保持当前的展开状态
  const oldExpanded = new Set(localItems.value.filter(x => x.expanded).map(x => x.id))
  
  localItems.value = state.value.items.map(x => ({ 
    ...x, 
    owner: { ...x.owner },
    expanded: oldExpanded.has(x.id) 
  }))
  dirty.value = false
}

watch(() => state.value?.revision, () => {
  if (!dirty.value) syncFromStore()
}, { immediate: true })

function toggleExpand(idx: number) {
  if (localItems.value[idx]) {
    localItems.value[idx].expanded = !localItems.value[idx].expanded
  }
}

function markDirty() {
  dirty.value = true
}

// 拖拽逻辑
function onDragStart(idx: number, ev: DragEvent) {
  if (localItems.value[idx]?.locked) return
  dragIndex.value = idx
  try {
    ev.dataTransfer?.setData('text/plain', String(idx))
    ev.dataTransfer!.effectAllowed = 'move'
  } catch {}
}

function onDragOver(_idx: number, ev: DragEvent) {
  ev.preventDefault()
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'
}

function onDrop(targetIdx: number, ev: DragEvent) {
  ev.preventDefault()
  const from = dragIndex.value
  if (from == null || from === targetIdx) return

  const lockFirstN = state.value?.lockFirstN ?? 1
  if (from < lockFirstN || targetIdx < lockFirstN) return

  const arr = localItems.value.slice()
  const [moved] = arr.splice(from, 1)
  arr.splice(targetIdx, 0, moved)
  localItems.value = arr
  dragIndex.value = null
  markDirty()
}

function onDragEnd() {
  dragIndex.value = null
}

function moveUp(idx: number) {
  const lockFirstN = state.value?.lockFirstN ?? 1
  if (idx <= lockFirstN) return
  const arr = localItems.value.slice()
  const tmp = arr[idx - 1]
  arr[idx - 1] = arr[idx]
  arr[idx] = tmp
  localItems.value = arr
  markDirty()
}

function moveDown(idx: number) {
  const arr = localItems.value.slice()
  if (idx >= arr.length - 1) return
  const lockFirstN = state.value?.lockFirstN ?? 1
  if (idx < lockFirstN) return
  const tmp = arr[idx + 1]
  arr[idx + 1] = arr[idx]
  arr[idx] = tmp
  localItems.value = arr
  markDirty()
}

// 通信
async function scan() {
  busy.value = true
  try { await send('middleware-order/scan') } finally { busy.value = false }
}

async function applyAndSave() {
  busy.value = true
  try {
    const order = localItems.value.map(x => x.id)
    await send('middleware-order/save', order)
    dirty.value = false
  } finally { busy.value = false }
}

async function reset() {
  busy.value = true
  try {
    await send('middleware-order/reset')
    dirty.value = false
    syncFromStore()
  } finally { busy.value = false }
}
</script>

<style scoped>
.page-container {
  padding: 20px;
  max-width: 1000px;
  margin: 0 auto;
}

.mw-card {
  width: 100%;
}
.mw-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.mw-title { font-size: 18px; font-weight: 600; }
.mw-subtitle { font-size: 12px; opacity: 0.8; }

.mw-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 16px;
  flex-wrap: wrap;
}
.mw-status {
  margin-left: auto;
  font-size: 12px;
  opacity: 0.8;
  display: flex;
  gap: 8px;
}
.status-unsaved { color: var(--k-color-warning); font-weight: bold; }

.mw-warn {
  border: 1px solid var(--k-color-warning);
  background: rgba(255, 165, 0, 0.05);
  padding: 10px;
  margin-bottom: 12px;
  border-radius: 6px;
}
.mw-warn-title { font-weight: bold; font-size: 13px; margin-bottom: 4px; color: var(--k-color-warning); }
.mw-warn-list { margin: 0; padding-left: 20px; font-size: 12px; opacity: 0.8; }

.mw-list { display: flex; flex-direction: column; gap: 8px; }

.mw-row {
  display: flex;
  gap: 12px;
  border: 1px solid var(--k-color-border);
  border-radius: 8px;
  padding: 10px;
  background: var(--k-color-bg-1);
  transition: box-shadow 0.2s;
}
.mw-row.expanded {
  border-color: var(--k-color-active);
  box-shadow: 0 2px 8px rgba(0,0,0,0.05);
}
.mw-row.dragging { opacity: 0.5; border-style: dashed; }
.mw-row.locked { background: var(--k-color-bg-2); opacity: 0.9; }

.mw-handle {
  width: 24px;
  display: flex;
  padding-top: 4px;
  justify-content: center;
  opacity: 0.6;
  cursor: grab;
  user-select: none;
}
.mw-row.locked .mw-handle { cursor: not-allowed; opacity: 0.4; }
.icon-drag { font-size: 18px; font-weight: bold; }

.mw-main {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

/* 第一行：标题与标签 */
.mw-line-top {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.mw-index {
  font-family: monospace;
  font-size: 12px;
  color: var(--k-color-text-2);
  min-width: 24px;
}
.mw-display {
  font-weight: 600;
  font-size: 15px;
  color: var(--k-color-text);
}
.mw-tags { display: flex; gap: 6px; }
.mw-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 4px;
  font-weight: 600;
  text-transform: uppercase;
  user-select: none;
  cursor: help;
}
.tag-global { background: var(--k-color-success); color: white; }
.tag-scoped { background: var(--k-color-primary); color: white; }
.tag-prepend { background: #e040fb; color: white; } /* 紫色高亮 */
.tag-info { background: var(--k-color-bg-3); color: var(--k-color-text-2); border: 1px solid var(--k-color-border); }

/* 第二行：元数据 */
.mw-meta {
  font-size: 12px;
  color: var(--k-color-text-2);
  display: flex;
  gap: 12px;
  align-items: center;
}
.meta-item { display: inline-flex; gap: 4px; }

/* 展开控制 */
.mw-details-ctrl { margin-top: 4px; }
.mw-link-btn {
  font-size: 12px;
  color: var(--k-color-active);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  user-select: none;
  padding: 2px 0;
}
.mw-link-btn:hover { text-decoration: underline; }
.toggle-icon { font-size: 10px; }

/* 详情面板 */
.mw-details-panel {
  margin-top: 8px;
  padding: 10px;
  background: var(--k-color-bg-2);
  border-radius: 6px;
  border: 1px solid var(--k-color-border);
}
.details-grid {
  display: grid;
  grid-template-columns: 80px 1fr;
  gap: 6px 12px;
  font-size: 12px;
  margin-bottom: 12px;
}
.d-label { color: var(--k-color-text-2); text-align: right; }
.d-value { color: var(--k-color-text); word-break: break-all; }
.code-font { font-family: monospace; }

.source-label { font-size: 12px; font-weight: 600; margin-bottom: 4px; color: var(--k-color-text-2); }
.mw-code-block {
  background: var(--k-color-bg-1);
  padding: 8px;
  border-radius: 4px;
  border: 1px solid var(--k-color-border);
  max-height: 300px;
  overflow: auto;
}
.mw-code-block pre {
  margin: 0;
  font-family: monospace;
  font-size: 11px;
  line-height: 1.4;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--k-color-text);
}

.mw-actions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  justify-content: center;
}
</style>