// 存储清理（T09）：顶栏钮的专属弹窗。三行账目（先看后删）→ 清理 → 完成条 + 账目刷新。
// 视觉与文案逐字照高保真原型 mock-清理弹窗.html；数据走 desk.js 的 fetchStorageStats/cleanStorage。
// 补充交互（拍板）：底部重新扫描钮、回收站行清空图标钮 + 二次确认弹窗（照原型场景⑥）。
import React from 'react'
import { cleanStorage, emptyTrash, fetchStorageStats, setDesk, report, useDesk } from './desk.js'
import { plural, t, useLang } from './i18n.js'
import { Dialog, Icon } from './ui.jsx'

/** 字节数人话：<1KB 显「<1 KB」，<1MB 显 KB 整数，否则 MB 一位小数（照原型 38.9 MB 风格）。 */
function fmtBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return t('<1 KB')
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

/** 「38.9 MB · 226 个」一行账目值（英文个数走复数）。 */
function fmtCell(entry) {
  if (!entry) return '—'
  return t('{size} · {n} 个', { size: fmtBytes(entry.bytes), n: entry.count ?? 0, s: plural(entry.count ?? 0, '', 's') })
}


export function StorageDialog() {
  useLang()
  const open = useDesk(s => s.storageOpen)
  const [stats, setStats] = React.useState(null)
  const [busy, setBusy] = React.useState(false)
  const [purging, setPurging] = React.useState(false)
  const [done, setDone] = React.useState(null)
  const [emptied, setEmptied] = React.useState(null)
  const [confirm, setConfirm] = React.useState(false)
  const [loadError, setLoadError] = React.useState(null)
  // 手动重扫入口（错误恢复用）：不关弹窗，账目取不回来就留在弹窗里给出错误行 + 重扫钮
  const scan = () => {
    setLoadError(null)
    setStats(null)
    fetchStorageStats().then(setStats).catch((err) => { report(err); setLoadError(err) })
  }
  React.useEffect(() => {
    if (!open) return undefined
    let alive = true
    setStats(null)
    setDone(null)
    setEmptied(null)
    setConfirm(false)
    setLoadError(null)
    fetchStorageStats().then((next) => { if (alive) setStats(next) }).catch((err) => { if (alive) { report(err); setLoadError(err) } })
    return () => { alive = false }
  }, [open])
  if (!open) return null
  const close = () => { if (!busy && !purging) setDesk({ storageOpen: null }) }
  const orphan = stats?.orphan
  const expired = stats?.trash?.expired
  const cleanable = Boolean(orphan?.count) || Boolean(expired?.count)
  const trash = stats?.trash
  const clean = async () => {
    if (busy || !cleanable) return
    setBusy(true)
    try {
      const result = await cleanStorage()
      setDone(result)
      setEmptied(null)
      // 完成后重扫，账目按新状态刷新；重扫失败保持 clean 响应的账目即可
      try {
        const fresh = await fetchStorageStats()
        setStats(fresh)
      } catch { /* 重扫失败就保持 clean 响应里的 used/trash，orphan 显示旧值也可接受 */ }
    } catch (err) {
      report(err)
    }
    setBusy(false)
  }
  // 清空回收站（照原型场景⑥的确认弹窗）：确认后物理删除 .trash 全部文件，重扫账目
  const purge = async () => {
    if (purging) return
    setPurging(true)
    try {
      const result = await emptyTrash()
      setConfirm(false)
      setDone(null)
      setEmptied(result)
      try {
        const fresh = await fetchStorageStats()
        setStats(fresh)
      } catch { /* 重扫失败就保持 empty-trash 响应里的账目 */ }
    } catch (err) {
      report(err)
    }
    setPurging(false)
  }
  const rows = [
    { key: 'used', cls: '', label: t('媒体文件'), hint: t('正在被灵感、素材库和成稿引用') },
    { key: 'orphan', cls: ' recyclable', label: t('已删除内容留下的文件'), hint: t('删掉灵感或重新配图后留在磁盘上；刚删的内容要等撤销期过了（或重启）才会出现在这里') },
    { key: 'trash', cls: '', label: t('回收站'), hint: t('之前清理挪进来的，超过 30 天会自动删除') },
  ]
  // 确认弹窗打开时整体换成确认视图（内部状态，Esc/取消回到主视图，不误删）
  if (confirm && trash?.count > 0) {
    return (
      <Dialog title={t('清空回收站')} onClose={() => { if (!purging) setConfirm(false) }} width={400}>
        <p className="md-confirm-lead">
          {t('把回收站里')} <b>{t('{n} 个文件（{size}）', { n: trash.count, size: fmtBytes(trash.bytes), s: plural(trash.count, '', 's') })}</b>{t('全部彻底删除？')}
        </p>
        <p className="md-storage-note">{t('此操作不可撤销。回收站里的文件已经不在任何内容里，删除后无法找回。')}</p>
        <div className="md-form-foot">
          <span style={{ flex: 1 }} />
          <button type="button" className="md-btn" onClick={() => setConfirm(false)} disabled={purging}>{t('取消')}</button>
          <button type="button" className="md-btn is-danger" onClick={purge} disabled={purging}>
            {purging ? <span className="md-shimmer">{t('正在删除…')}</span> : t('全部删除')}
          </button>
        </div>
      </Dialog>
    )
  }
  return (
    <Dialog title={t('清理存储')} onClose={close}>
      {emptied ? (
        <div className="md-storage-done">
          <Icon name="check" size={13} />
          <span>{t('已彻底删除 {n} 个文件（{size}）', { n: emptied.purged ?? 0, size: fmtBytes(emptied.purgedBytes), s: plural(emptied.purged ?? 0, '', 's') })}</span>
        </div>
      ) : done ? (
        <div className="md-storage-done">
          <Icon name="check" size={13} />
          <span>
            {t('已回收 {n} 个文件（{size}），挪进了回收站。', { n: done.moved ?? 0, size: fmtBytes(done.movedBytes), s: plural(done.moved ?? 0, '', 's') })}
            {(done.purged ?? 0) > 0 ? t('回收站里超过 30 天的 {n} 个旧文件已彻底删除（{size}）。', { n: done.purged, size: fmtBytes(done.purgedBytes), s: plural(done.purged, '', 's') }) : null}
          </span>
        </div>
      ) : null}
      <div className="md-storage-rows">
        {rows.map(row => (
          <div className="md-storage-row" key={row.key}>
            <span className="k">{row.label}<small>{row.hint}</small></span>
            {stats ? (
              <span className={`v${row.cls}${row.key === 'trash' ? ' md-v-col' : ''}`}>
                {fmtCell(stats[row.key])}
                {row.key === 'trash' && trash?.count > 0 ? (
                  <button type="button" className="md-empty-trash" title={t('清空回收站')} onClick={() => setConfirm(true)}>
                    <Icon name="trash" size={13} />
                  </button>
                ) : null}
              </span>
            ) : <span className="v md-shimmer">{t('正在扫描…')}</span>}
          </div>
        ))}
      </div>
      <p className="md-storage-note">{cleanable || busy || !stats ? t('清理把留下的文件挪进回收站，误删了还能在文件目录找回；回收站里超过 30 天的会自动彻底删除，正在成稿的图片不受影响。') : t('很干净，没有留下多余文件。插件每次启动时也会自动清理回收站里超过 30 天的旧文件。')}</p>
      {loadError ? (
        <div className="md-storage-error">
          <span className="md-storage-note is-error">{t('账目没取回来：{msg}', { msg: loadError?.message || String(loadError) })}</span>
          <button type="button" className="md-btn" onClick={scan} disabled={busy}>{t('重新扫描')}</button>
        </div>
      ) : null}
      <div className="md-form-foot">
        <button type="button" className="md-btn" onClick={scan} disabled={busy}>{t('重新扫描')}</button>
        <span style={{ flex: 1 }} />
        <button type="button" className="md-btn" onClick={close} disabled={busy}>{t('关闭')}</button>
        {done && !cleanable ? (
          <button type="button" className="md-btn is-primary" disabled>{t('已清理')}</button>
        ) : (
          <button type="button" className="md-btn is-primary" onClick={clean} disabled={busy || !cleanable}>
            {busy ? <span className="md-shimmer">{t('正在清理…')}</span> : t('清理')}
          </button>
        )}
      </div>
    </Dialog>
  )
}
