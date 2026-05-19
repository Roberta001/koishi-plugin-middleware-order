import { Context, Schema, Logger } from 'koishi'
import { DataService } from '@koishijs/plugin-console'
import { resolve, dirname } from 'path'
import { promises as fs } from 'fs'

export const name = 'middleware-order'
export const inject = ['console']

const logger = new Logger('middleware-order')

export interface Config {
  file: string
  lockFirstN: number
  authority: number
  enableSigHash: boolean
  sigHashMaxLen: number
}

export const Config: Schema<Config> = Schema.object({
  file: Schema.string().default('./data/middleware-order.json')
    .description('持久化 JSON 路径（相对 baseDir）。'),
  lockFirstN: Schema.natural().default(0)
    .description('锁定最前面的 N 个 middleware（本配置暂无意义，默认0）。'),
  authority: Schema.natural().default(3)
    .description('控制台访问权限等级。'),
  enableSigHash: Schema.boolean().default(true)
    .description('使用 callback.toString() hash 作为辅助指纹。'),
  sigHashMaxLen: Schema.natural().default(100000)
    .description('源码参与 hash 计算的最大长度。'),
})

// ---------------- 类型定义 ----------------

type MiddlewareItem = {
  id: string
  runtimeIndex: number
  displayName: string
  locked: boolean
  owner: { 
    entryId?: string
    pluginName?: string 
  }
  isGlobal: boolean
  prepend: boolean
  argsCount: number
  source: string
}

type MiddlewareOrderState = {
  revision: number
  lockFirstN: number
  file: string
  savedOrder: string[]
  items: MiddlewareItem[]
  missing: string[]
  lastSavedAt?: number
  lastAppliedAt?: number
}

type PersistedFile = {
  version: 1
  updatedAt: number
  lockFirstN: number
  order: string[]
}

declare module '@koishijs/plugin-console' {
  namespace Console {
    interface Services {
      middlewareOrder: MiddlewareOrderProvider
    }
  }

  interface Events {
    'middleware-order/scan'(): Promise<MiddlewareOrderState>
    'middleware-order/save'(order: string[]): Promise<MiddlewareOrderState>
    'middleware-order/reset'(): Promise<MiddlewareOrderState>
  }
}

// ---------------- Service ----------------

class MiddlewareOrderProvider extends DataService<MiddlewareOrderState> {
  private revision = 0
  private lastSavedAt?: number
  private lastAppliedAt?: number

  // 修复：必须添加 public config 才能在类方法中访问 this.config
  constructor(public ctx: Context, public config: Config) {
    super(ctx, 'middlewareOrder')
  }

  async get(): Promise<MiddlewareOrderState> {
    const saved = await this.readPersisted().catch(err => {
      // 仅在非文件不存在错误时警告
      if ((err as any)?.code !== 'ENOENT') {
        logger.warn('Failed to read persisted file during get():', err)
      }
      return null
    })
    
    const savedOrder = saved?.order ?? []
    // 如果文件里存了 lockFirstN，优先用文件的，否则用配置的
    const lockFirstN = this.config.lockFirstN

    const { items } = this.scanHooks(lockFirstN)

    const present = new Set(items.map(x => x.id))
    const missing = savedOrder.filter(id => !present.has(id))

    return {
      revision: ++this.revision,
      lockFirstN,
      file: this.basePath(), // 返回绝对路径方便调试
      savedOrder,
      items,
      missing,
      lastSavedAt: this.lastSavedAt ?? saved?.updatedAt,
      lastAppliedAt: this.lastAppliedAt,
    }
  }

  private basePath() {
    return resolve(this.ctx.baseDir, this.config.file)
  }

  private async ensureDir() {
    const filePath = this.basePath()
    await fs.mkdir(dirname(filePath), { recursive: true })
  }

  private async readPersisted(): Promise<PersistedFile | null> {
    const filePath = this.basePath()
    try {
      const raw = await fs.readFile(filePath, 'utf8')
      const data = JSON.parse(raw) as Partial<PersistedFile>
      if (data?.version !== 1 || !Array.isArray(data.order)) {
        logger.warn('Invalid JSON format in %c', filePath)
        return null
      }
      return {
        version: 1,
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        lockFirstN: typeof data.lockFirstN === 'number' ? data.lockFirstN : this.config.lockFirstN,
        order: data.order.filter(x => typeof x === 'string'),
      }
    } catch (err: any) {
      if (err.code === 'ENOENT') return null // 文件不存在，正常情况
      throw err // 其他错误（权限、JSON解析失败）抛出
    }
  }

  private async writePersisted(lockFirstN: number, order: string[]) {
    await this.ensureDir()
    const filePath = this.basePath()
    const payload: PersistedFile = {
      version: 1,
      updatedAt: Date.now(),
      lockFirstN,
      order,
    }
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
    this.lastSavedAt = payload.updatedAt
    logger.info('Saved order to %c (%d items)', filePath, order.length)
  }

  private async deletePersisted() {
    const filePath = this.basePath()
    await fs.unlink(filePath).catch(() => {})
    logger.info('Deleted persisted config.')
  }

  private getProcessorHooks(): any[] {
    const app: any = this.ctx.root
    // 兼容性获取 hooks 数组
    const hooks = app?.$processor?._hooks || app?.[Context.events]?._hooks?.['middleware']
    if (!Array.isArray(hooks)) return []
    return hooks
  }

  // 获取并生成带 ID 的中间件列表
  private scanHooks(lockFirstN: number): { items: MiddlewareItem[]; hookRefs: any[] } {
    const hooks = this.getProcessorHooks()
    const itemList: MiddlewareItem[] = []
    const occurrence = new Map<string, number>()

    for (let i = 0; i < hooks.length; i++) {
      const hook = hooks[i]
      
      const scope = hook?.ctx?.scope
      const entry = scope?.entry
      const entryId: string | undefined = entry?.id
      const pluginName: string | undefined = entry?.options?.name || scope?.name

      const ownerKey = entryId ? `entry:${entryId}` : pluginName ? `name:${pluginName}` : 'unknown'
      
      const cb = hook?.callback
      const callbackName = typeof cb?.name === 'string' && cb.name ? cb.name : '(anonymous)'
      const argsCount = cb?.length ?? 0
      
      // 获取源码 (限制长度)
      const sourceRaw = cb?.toString?.() || ''
      const source = sourceRaw.slice(0, 100000)

      const isGlobal = hook?.global ?? (hook?.ctx === this.ctx.root)
      const prepend = hook?.prepend ?? false

      const sigHash = this.config.enableSigHash ? hashStringSafe(cb?.toString?.(), this.config.sigHashMaxLen) : 'nohash'
      const groupKey = `${ownerKey}::${callbackName}::${sigHash}`

      const n = (occurrence.get(groupKey) ?? 0) + 1
      occurrence.set(groupKey, n)

      const id = `${groupKey}::${n}`
      const locked = i < lockFirstN

      itemList.push({
        id,
        runtimeIndex: i,
        displayName: callbackName,
        locked,
        owner: { entryId, pluginName },
        isGlobal,
        prepend,
        argsCount,
        source
      })
    }

    return { items: itemList, hookRefs: hooks }
  }

  // 核心排序逻辑
  private applyOrderInternal(order: string[], lockFirstN: number) {
    const hooks = this.getProcessorHooks()
    if (!hooks.length) {
      logger.debug('No hooks to reorder.')
      return
    }

    const { items } = this.scanHooks(lockFirstN)
    const idToIndex = new Map(items.map((it, idx) => [it.id, idx]))

    // 保护：锁定区永远保持最前且不移动
    const lockedHooks = hooks.slice(0, lockFirstN)
    const unlockedStart = lockFirstN

    // 计算 rank
    const rankMap = new Map<string, number>()
    order.forEach((id, idx) => rankMap.set(id, idx))

    // 排序
    const unlocked = items
      .slice(unlockedStart)
      .map(it => ({
        it,
        rank: rankMap.has(it.id) ? (rankMap.get(it.id) as number) : Number.POSITIVE_INFINITY,
      }))
      .sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank
        return a.it.runtimeIndex - b.it.runtimeIndex
      })

    // 重建数组
    const newHooks: any[] = lockedHooks.slice()
    let matchCount = 0

    for (const { it } of unlocked) {
      const idx = idToIndex.get(it.id)
      if (idx == null) continue
      newHooks.push(hooks[idx])
      if (rankMap.has(it.id)) matchCount++
    }

    // 安全检查
    if (newHooks.length !== hooks.length) {
      logger.warn('Reorder mismatch: new=%d, old=%d. Aborting to ensure stability.', newHooks.length, hooks.length)
      return
    }

    // 原地替换
    hooks.splice(0, hooks.length, ...newHooks)
    this.lastAppliedAt = Date.now()
    
    logger.info('Applied order: %d hooks sorted (matched %d from save)', hooks.length, matchCount)
  }

  async scanOnly(): Promise<MiddlewareOrderState> {
    this.refresh()
    return this.get()
  }

  async saveAndApply(order: string[]): Promise<MiddlewareOrderState> {
    const lockFirstN = this.config.lockFirstN
    this.applyOrderInternal(order, lockFirstN)
    await this.writePersisted(lockFirstN, order)
    this.refresh()
    return this.get()
  }

  async reset(): Promise<MiddlewareOrderState> {
    await this.deletePersisted()
    this.refresh()
    return this.get()
  }

  async applyOnReady() {
    const filePath = this.basePath()
    logger.info('Loading persisted order from: %c', filePath)
    
    try {
      const saved = await this.readPersisted()
      
      if (!saved) {
        logger.info('No saved order file found (or empty). Skipping apply.')
        return
      }

      if (!saved.order || saved.order.length === 0) {
        logger.info('Saved order is empty.')
        return
      }

      // 使用文件中的 lockFirstN，或者配置文件的
      const lockFirstN = saved.lockFirstN ?? this.config.lockFirstN
      this.applyOrderInternal(saved.order, lockFirstN)

    } catch (err) {
      logger.error('Failed to apply persisted order:', err)
    }
  }
}

export function apply(ctx: Context, config: Config) {
  const provider = new MiddlewareOrderProvider(ctx, config)
  
  // 注册 DataService
  // 注意：DataService 构造函数会自动注册服务，不要手动 ctx.plugin

  ctx.console.addEntry({
    dev: resolve(__dirname, '../client/index.ts'),
    prod: resolve(__dirname, '../dist'),
  })

  ctx.console.addListener('middleware-order/scan', async () => {
    return provider.scanOnly()
  }, { authority: config.authority })

  ctx.console.addListener('middleware-order/save', async (order: string[]) => {
    const sanitized = Array.isArray(order) ? order.filter(x => typeof x === 'string') : []
    return provider.saveAndApply(sanitized)
  }, { authority: config.authority })

  ctx.console.addListener('middleware-order/reset', async () => {
    return provider.reset()
  }, { authority: config.authority })

  // 关键修复：确保在 ready 时执行，且增加少许延迟以等待其他插件准备就绪
  ctx.on('ready', async () => {
    // 使用 setTimeout 0 将任务推入下一个事件循环，确保大部分同步注册的中间件已就位
    setTimeout(async () => {
      try {
        await provider.applyOnReady()
        provider.refresh() // 通知前端更新数据
        logger.info('Middleware order applied after startup delay.')
      } catch (err) {
        logger.warn('Failed to apply order on ready:', err)
      }
    }, 3000)
  })
}

// ---------- helpers ----------

function hashStringSafe(input?: string, maxLen = 100000) {
  if (!input) return '0'
  const s = input.replace(/\s+/g, ' ').trim().slice(0, maxLen)
  return fnv1a(s)
}

function fnv1a(str: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i)
    hash = (hash * 0x01000193) >>> 0
  }
  return hash.toString(16)
}