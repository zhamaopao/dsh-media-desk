import React from 'react'
import { loadDesk, useDesk } from './desk.js'
import { Dialog } from './ui.jsx'
import { lang } from './i18n.js'

export function CreatorSync() {
  const [open, setOpen] = React.useState(false)
  const en = lang() === 'en'
  return <>
    <button type="button" className="md-btn" onClick={() => setOpen(true)}>{en ? 'Creator analytics' : '同步创作后台'}</button>
    {open && <SyncDialog close={() => setOpen(false)} en={en} />}
  </>
}

function SyncDialog({ close, en }) {
  const accounts = useDesk(s => s.state.accounts)
  const options = accounts.filter(a => a.platform && !a.sample && !a.archived)
  const [id, select] = React.useState(options[0]?.id || '')
  const [info, setInfo] = React.useState({})
  const [url, change] = React.useState('')
  const [token, key] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [message, report] = React.useState('')
  const send = async (action, extra = {}) => {
    const response = await fetch('media-desk/creator', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-media-desk-lang': lang() },
      body: JSON.stringify({ accountId: id, action, ...extra }),
    })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || String(response.status))
    return data
  }
  React.useEffect(() => {
    let active = true
    setInfo({}); report(''); key(''); change('')
    if (id) send('status').then(data => { if (active) setInfo(data) }).catch(err => { if (active) report(err.message) })
    return () => { active = false }
  }, [id])
  const run = async (action, file) => {
    if (!id || busy) return
    setBusy(true); report('')
    try {
      if (file?.size > 2000000) throw new Error(en ? 'Maximum file size is 2 MB' : '文件最大 2 MB，请拆分后再导入')
      const result = await send(action, file ? { text: await file.text() } : action === 'connect' ? { url, token } : {})
      key(''); change('')
      setInfo(await send('status'))
      report(action === 'disconnect' ? (en ? 'Disconnected' : '已停止同步并清除本地授权') : en
        ? 'New posts ' + result.added + ' · snapshots ' + result.updated + ' · skipped ' + result.skipped
        : '新增作品 ' + result.added + ' · 记录数据 ' + result.updated + ' · 跳过重复 ' + result.skipped)
      if (action !== 'disconnect') await loadDesk()
    } catch (err) { report(err.message) }
    finally { setBusy(false) }
  }
  return <Dialog title={en ? 'Creator analytics' : '同步创作后台'} width={510} onClose={() => { if (!busy) close() }}>
    <div className="md-form">
      {!options.length ? <p>{en ? 'Create a profile in Accounts first.' : '请先在账号列表创建运营账号。示例账号不能同步真实数据。'}</p> : <>
        <label className="md-field">{en ? 'Destination account' : '导入到账号'}
          <select disabled={busy} value={id} onChange={e => select(e.target.value)}>{options.map(a => <option key={a.id} value={a.id}>{a.platform} · {a.handle || a.title || a.id}</option>)}</select>
        </label>
        <label className="md-field">{en ? 'Import CSV or JSON' : '从后台导出文件导入'}
          <small>{en ? 'UTF-8 CSV or JSON with a post ID and cumulative metrics. Up to 1,000 posts.' : '支持 UTF-8 CSV 或 JSON，每批最多 1000 条。表头示例为作品ID、标题、播放量、点赞、评论、收藏。请使用累计值。'}</small>
          <input type="file" disabled={busy} accept=".csv,.tsv,.json" onChange={e => { const file = e.target.files[0]; e.target.value = ''; if (file) run('file', file) }} />
        </label>
        {info.connected ? <>
          <small>{info.host} · {en ? 'Last synced' : '上次同步'} {new Date(info.last).toLocaleString()}</small>
          <button type="button" disabled={busy} className="md-btn is-primary" onClick={() => run('sync')}>{en ? 'Sync now' : '立即同步'}</button>
          <button type="button" disabled={busy} className="md-link-btn" onClick={() => run('disconnect')}>{en ? 'Disconnect and remove token' : '停止同步并清除授权'}</button>
        </> : <>
          <label className="md-field">{en ? 'Hourly sync (optional)' : '每小时自动同步（可选）'}
            <small>{en ? 'Authorized HTTPS GET feed for this account. Keep Harness running. The token is stored locally.' : '填写此账号授权的 HTTPS 数据接口，返回作品列表。工作台运行时定期读取，令牌保存在本机。请勿填写后台登录页或密码。'}</small>
            <input type="url" disabled={busy} value={url} onChange={e => change(e.target.value)} placeholder="https://…/posts" />
          </label>
          <input type="password" disabled={busy} autoComplete="off" placeholder={en ? 'Bearer token (optional)' : '只读 Bearer 令牌（可选）'} value={token} onChange={e => key(e.target.value)} />
          <button type="button" className="md-btn is-primary" disabled={busy || !url} onClick={() => run('connect')}>{en ? 'Connect and sync' : '连接并同步'}</button>
        </>}
      </>}
      <div role="status">{busy ? (en ? 'Syncing…' : '同步中…') : message}</div>
      <button type="button" disabled={busy} className="md-btn" onClick={close}>{en ? 'Done' : '完成'}</button>
    </div>
  </Dialog>
}
