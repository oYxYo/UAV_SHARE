/**
 * Flight Log（MVP）
 *
 * - JSONL 持久化：每个 UAV（uavKey=SN）一份文件
 * - in-memory tail：为最近事件提供快速查询/实时展示
 *
 * JSONL 每行结构尽量保持宽松（payload 为 object），以避免 schema 频繁演进导致历史不可读。
 */

'use strict'

const fs = require('fs')
const path = require('path')

const { logger, baseLogFields } = require('../../core/logger')
const { runtimeDir } = require('../../runtimePaths')

const DATA_DIR = path.join(runtimeDir, 'data', 'flight-log')

/** @type {Map<string, any[]>} uavKey -> tail events (append order) */
const tailByUavKey = new Map()

const DEFAULT_TAIL_MAX = 5000

function uavKeyToFilename(uavKey) {
  return Buffer.from(uavKey, 'utf8').toString('base64url') + '.jsonl'
}

function filenameToUavKey(filename) {
  if (!filename.endsWith('.jsonl')) return null
  try {
    return Buffer.from(filename.slice(0, -'.jsonl'.length), 'base64url').toString('utf8')
  } catch {
    return null
  }
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true })
  }
}

function eventSortKey(e) {
  // 首选事件内 ts，其次 serverReceivedAt，最后按入队顺序兜底
  const t1 = typeof e?.ts === 'string' ? Date.parse(e.ts) : NaN
  const t2 = typeof e?.serverReceivedAt === 'string' ? Date.parse(e.serverReceivedAt) : NaN
  return Number.isFinite(t1) ? t1 : Number.isFinite(t2) ? t2 : 0
}

function appendLine(uavKey, eventObj) {
  try {
    ensureDataDir()
    const line = JSON.stringify(eventObj)
    fs.appendFileSync(path.join(DATA_DIR, uavKeyToFilename(uavKey)), line + '\n', 'utf8')
  } catch (e) {
    logger.error(
      baseLogFields({ uavKey, route: 'FLIGHT_LOG_APPEND', error: e && e.message ? e.message : 'flight_log_append_failed' }),
      'flightLogStore: append failed',
    )
  }
}

function loadTailFromDisk(tailMax = DEFAULT_TAIL_MAX) {
  ensureDataDir()
  const files = fs.readdirSync(DATA_DIR)
  for (const fileName of files) {
    if (!fileName.endsWith('.jsonl')) continue
    const uavKey = filenameToUavKey(fileName)
    if (!uavKey) continue
    const fp = path.join(DATA_DIR, fileName)
    let text = ''
    try {
      text = fs.readFileSync(fp, 'utf8')
    } catch (e) {
      logger.error(baseLogFields({ uavKey, route: 'FLIGHT_LOG_READ', error: e && e.message ? e.message : 'flight_log_read_failed' }), 'flightLogStore: read failed')
      continue
    }
    const lines = text.split(/\r?\n/)
    const events = []
    // 只保留 tailMax 行（后面行数决定是否需要完整读取）
    const start = Math.max(0, lines.length - tailMax)
    for (let i = start; i < lines.length; i++) {
      const trimmed = lines[i]?.trim()
      if (!trimmed) continue
      try {
        const obj = JSON.parse(trimmed)
        events.push(obj)
      } catch {
        // skip bad line
      }
    }
    if (events.length > 0) {
      tailByUavKey.set(uavKey, events)
    }
  }
}

/**
 * @param {Object} eventObj
 * @param {string} eventObj.type
 * @param {string} eventObj.uavKey
 * @param {string} eventObj.ts
 */
function recordFlightLogEvent(eventObj, options = {}) {
  if (!eventObj || typeof eventObj !== 'object') return
  const uavKey = typeof eventObj.uavKey === 'string' ? eventObj.uavKey : ''
  if (!uavKey) return

  const nowIso = new Date().toISOString()
  const normalized = {
    id: typeof eventObj.id === 'string' ? eventObj.id : `${Date.now()}_${Math.random().toString(16).slice(2)}`,
    uavKey,
    type: typeof eventObj.type === 'string' ? eventObj.type : 'unknown',
    ts: typeof eventObj.ts === 'string' ? eventObj.ts : nowIso,
    serverReceivedAt: typeof eventObj.serverReceivedAt === 'string' ? eventObj.serverReceivedAt : nowIso,
    taskId: eventObj.taskId != null ? String(eventObj.taskId) : undefined,
    level: eventObj.level != null ? String(eventObj.level) : undefined,
    payload: eventObj.payload && typeof eventObj.payload === 'object' ? eventObj.payload : undefined,
  }

  appendLine(uavKey, normalized)

  const tailMax = typeof options.tailMax === 'number' ? options.tailMax : DEFAULT_TAIL_MAX
  const prev = tailByUavKey.get(uavKey) || []
  prev.push(normalized)
  if (prev.length > tailMax) {
    prev.splice(0, prev.length - tailMax)
  }
  tailByUavKey.set(uavKey, prev)

  return normalized
}

/**
 * @param {Object} args
 * @param {string} args.uavKey
 * @param {number} [args.limit]
 * @param {string[]} [args.types]
 * @param {string} [args.taskId]
 * @param {string} [args.sinceTs] ISO string (optional)
 */
function queryFlightLogEvents(args) {
  const uavKey = typeof args?.uavKey === 'string' ? args.uavKey : ''
  if (!uavKey) return []
  const limitRaw = args?.limit
  const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(500, Math.trunc(limitRaw))) : 200

  const types = Array.isArray(args?.types) ? args.types.filter((t) => typeof t === 'string') : null
  const taskId = typeof args?.taskId === 'string' ? args.taskId : null
  const sinceTs = typeof args?.sinceTs === 'string' && args.sinceTs ? args.sinceTs : null

  const sinceMs = sinceTs ? Date.parse(sinceTs) : NaN
  const hasSince = Number.isFinite(sinceMs)

  const events = tailByUavKey.get(uavKey) || []
  const filtered = events.filter((e) => {
    if (!e || typeof e !== 'object') return false
    if (types && !types.includes(String(e.type))) return false
    if (taskId && String(e.taskId || '') !== String(taskId)) return false
    if (hasSince) {
      const ms = Date.parse(String(e.ts || ''))
      if (!Number.isFinite(ms) || ms < sinceMs) return false
    }
    return true
  })

  filtered.sort((a, b) => eventSortKey(b) - eventSortKey(a))
  return filtered.slice(0, limit)
}

/**
 * 删除某 UAV 的飞行日志内存索引与 JSONL 文件（不碰场景目录）。
 * @param {string} uavKey
 * @returns {{ removed: boolean }}
 */
function removeFlightLogForUavKey(uavKey) {
  const key = typeof uavKey === 'string' ? uavKey.trim() : ''
  if (!key) return { removed: false }
  const had = tailByUavKey.has(key)
  tailByUavKey.delete(key)
  const fp = path.join(DATA_DIR, uavKeyToFilename(key))
  try {
    if (fs.existsSync(fp)) {
      fs.unlinkSync(fp)
      return { removed: true }
    }
  } catch (e) {
    logger.error(
      baseLogFields({
        uavKey: key,
        route: 'FLIGHT_LOG_REMOVE',
        error: e && e.message ? e.message : 'flight_log_remove_failed',
      }),
      'flightLogStore: remove failed',
    )
  }
  return { removed: had }
}

module.exports = {
  DEFAULT_TAIL_MAX,
  recordFlightLogEvent,
  queryFlightLogEvents,
  loadTailFromDisk,
  tailByUavKey,
  removeFlightLogForUavKey,
}

