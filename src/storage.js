// 存储清理：媒体文件（files/）的引用收集、孤儿判定、回收站。
// 只处理 media-desk/files/ 下的普通文件；state.json 本身不归这里管。
// 本模块不 import store.js——store 反过来引用这里的正则与纯函数，避免循环依赖。
import { mkdir, readdir, rename, stat, unlink, utimes } from 'node:fs/promises'
import { join } from 'node:path'

/** state 与撤销快照里媒体引用的统一形态："media-desk/files/<文件名>"。 */
export const REF_PATTERN = /"media-desk\/files\/([\w.-]+)"/g

/**
 * 收集 state 里被引用的全部媒体文件名（相对 files/）。
 * 走 JSON.stringify + 正则而不是逐字段枚举：以后新字段挂了媒体也自动覆盖。
 * @param {*} state - 任意可序列化的状态。
 * @returns {Set<string>} 文件名集合。
 */
export function collectRefs(state) {
  const refs = new Set()
  if (!state) return refs
  for (const match of JSON.stringify(state).matchAll(REF_PATTERN)) refs.add(match[1])
  return refs
}

/**
 * 收集撤销栈快照（{before, after} JSON 字符串数组）里的媒体引用。
 * 撤销能找回的文件都算「活」，否则删条目 → 清理 → 撤销 = 破图。
 * @param {{before?: string, after?: string}[]} entries - store.undo 的各格。
 * @returns {Set<string>} 文件名集合。
 */
export function collectUndoRefs(entries) {
  const refs = new Set()
  if (!Array.isArray(entries)) return refs
  for (const entry of entries) {
    for (const text of [entry?.before, entry?.after]) {
      if (typeof text !== 'string') continue
      for (const match of text.matchAll(REF_PATTERN)) refs.add(match[1])
    }
  }
  return refs
}

/**
 * 扫孤儿：files/ 下（不递归）不在 live 集合里、且 mtime 距 now 超过 minAgeMs 的普通文件。
 * 点开头的隐藏/临时文件跳过，.trash 目录本身不是普通文件也进不来。
 * 5 分钟豁免窗口保护 producer 先落盘后落引用的中间态。
 * @param {string} filesDir - media-desk/files/ 目录。
 * @param {Set<string>} live - 在用文件名集合。
 * @param {Date} now - 当前时间。
 * @param {{minAgeMs?: number}} [options] - 孤儿最小年龄，默认 5 分钟。
 * @returns {Promise<{file: string, size: number, mtime: Date}[]>}
 */
export async function scanOrphans(filesDir, live, now = new Date(), { minAgeMs = 300000 } = {}) {
  const cutoff = now.getTime() - minAgeMs
  let entries
  try {
    entries = await readdir(filesDir, { withFileTypes: true })
  } catch {
    return []
  }
  const orphans = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || live.has(entry.name)) continue
    try {
      const info = await stat(join(filesDir, entry.name))
      if (info.mtimeMs > cutoff) continue
      orphans.push({ file: entry.name, size: info.size, mtime: new Date(info.mtimeMs) })
    } catch { /* 刚好被别的进程删了就当没看见 */ }
  }
  return orphans
}

/**
 * 回收站账目：.trash 内全部普通文件的字节数/个数，及其中超过 trashDays 的过期子集。
 * @param {string} filesDir
 * @param {Date} now
 * @param {{trashDays?: number}} [options] - 过期阈值，默认 30 天（mtime）。
 * @returns {Promise<{bytes: number, count: number, expired: {bytes: number, count: number}}>}
 */
export async function scanTrash(filesDir, now = new Date(), { trashDays = 30 } = {}) {
  const trash = { bytes: 0, count: 0, expired: { bytes: 0, count: 0 } }
  let entries
  try {
    entries = await readdir(join(filesDir, '.trash'), { withFileTypes: true })
  } catch {
    return trash
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    try {
      const info = await stat(join(filesDir, '.trash', entry.name))
      trash.bytes += info.size
      trash.count += 1
      if (now.getTime() - info.mtimeMs > trashDays * 86400000) {
        trash.expired.bytes += info.size
        trash.expired.count += 1
      }
    } catch { /* 读不到就少算一个 */ }
  }
  return trash
}

/**
 * 清理：孤儿逐个挪进 .trash（rename 原子；目标撞名加 .bak-{时间戳} 重试一次，再失败跳过），
 * 然后 .trash 内超过 trashDays 的旧文件物理删除。逐文件 try/catch，单个失败不中断。
 * 挪入成功后用 utimes 重置该文件的 mtime 为本次清理时刻——回收站 30 天倒计时从挪入起算，
 * 否则 rename 保留的老 mtime 会让「40 天前的老孤儿」在同一请求内被 purgeExpiredTrash 立即删掉。
 * 双进程同时 POST clean 时，同一过期文件可能被两侧各 unlink 一次（第二个抛错被吞），purged 计数可能双记；
 * rename 原子性保证不会重复删除实际文件，只影响回执数字，接受不改。
 * @param {string} filesDir
 * @param {{file: string, size?: number}[]} orphans - scanOrphans 的结果。
 * @param {Date} now
 * @param {{trashDays?: number}} [options]
 * @returns {Promise<{moved: number, movedBytes: number, purged: number, purgedBytes: number}>}
 */
export async function cleanUp(filesDir, orphans, now = new Date(), { trashDays = 30 } = {}) {
  const trashDir = join(filesDir, '.trash')
  await mkdir(trashDir, { recursive: true })
  let moved = 0
  let movedBytes = 0
  for (const orphan of orphans) {
    const from = join(filesDir, orphan.file)
    try {
      // Windows 的 rename 自带覆盖语义，撞名不会报错——必须先查目标存在性，
      // 否则双进程撞车时会把回收站里的同名旧文件悄悄覆盖掉
      let target = join(trashDir, orphan.file)
      try {
        await stat(target)
        target = join(trashDir, `${orphan.file}.bak-${Date.now()}`)
      } catch { /* 目标不存在，用原名 */ }
      try {
        await rename(from, target)
      } catch {
        // 撞上了刚被另一进程挪进来的同名文件：换个名字再试一次
        target = join(trashDir, `${orphan.file}.bak-${Date.now()}`)
        await rename(from, target)
      }
      // 回收站时钟从挪入起算：老孤儿入站即过期是 C1 陷阱，mtime 必须重置
      try {
        await utimes(target, now, now)
      } catch { /* 时钟没重置也只是老 mtime 沿用，下轮启动钩子兜底 */ }
      moved += 1
      movedBytes += orphan.size || 0
    } catch { /* 两跳都失败：放弃这个文件，不影响其余 */ }
  }
  const expired = await purgeExpiredTrash(filesDir, now, { trashDays })
  return { moved, movedBytes, purged: expired.purged, purgedBytes: expired.purgedBytes }
}

/**
 * 清空回收站（用户拍板的危险操作）：.trash 内全部普通文件物理删除，无视 30 天。
 * 与 purgeExpiredTrash 分开实现：后者按 mtime 过滤，这里全删——共用只有几行，抽函数反而绕。
 * 只删普通文件（entry.isFile 过滤，目录保留）；逐文件 try/catch，单个失败不中断。
 * @param {string} filesDir
 * @param {{exclude?: Set<string>|null}} [options] - 跳过的文件名集合（预留）。
 * @returns {Promise<{purged: number, purgedBytes: number}>}
 */
export async function emptyTrash(filesDir, { exclude = null } = {}) {
  const trashDir = join(filesDir, '.trash')
  let entries
  try {
    entries = await readdir(trashDir, { withFileTypes: true })
  } catch {
    return { purged: 0, purgedBytes: 0 }
  }
  let purged = 0
  let purgedBytes = 0
  for (const entry of entries) {
    if (!entry.isFile() || exclude?.has?.(entry.name)) continue
    const file = join(trashDir, entry.name)
    try {
      const info = await stat(file)
      await unlink(file)
      purged += 1
      purgedBytes += info.size
    } catch { /* 单个失败不中断，剩余继续 */ }
  }
  return { purged, purgedBytes }
}

/**
 * 只清回收站过期项（启动钩子用，不碰孤儿）：.trash 内 mtime 超过 trashDays 的文件 unlink。
 * @param {string} filesDir
 * @param {Date} now
 * @param {{trashDays?: number}} [options]
 * @returns {Promise<{purged: number, purgedBytes: number}>}
 */
export async function purgeExpiredTrash(filesDir, now = new Date(), { trashDays = 30 } = {}) {
  const trashDir = join(filesDir, '.trash')
  const cutoff = now.getTime() - trashDays * 86400000
  let entries
  try {
    entries = await readdir(trashDir, { withFileTypes: true })
  } catch {
    return { purged: 0, purgedBytes: 0 }
  }
  let purged = 0
  let purgedBytes = 0
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const file = join(trashDir, entry.name)
    try {
      const info = await stat(file)
      if (info.mtimeMs >= cutoff) continue
      await unlink(file)
      purged += 1
      purgedBytes += info.size
    } catch { /* 删不掉的下次启动再试 */ }
  }
  return { purged, purgedBytes }
}
