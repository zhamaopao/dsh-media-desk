// dsh-media-desk host 半片：/media-desk/* 接口、文件服务和模型调用。
import { createReadStream } from 'node:fs'
import { execFile } from 'node:child_process'
import { stat, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assistantModelOverride, callModel, chatPrompts, defaultSelection, extractJson, modelInfo, modelStatus, setAssistantModel } from './ai.js'
import { defaultExportDir, resolveExportDir, saveProduction } from './export.js'
import { assertPublicUrl, harvest, harvestText } from './harvest.js'
import { generateImage } from './images.js'
import { generateToolImage, imageTool } from './image-tool.js'
import { localIntent } from './intents.js'
import { computeInsights, exportSkill, proposeRules } from './learn.js'
import { createMonidRunner, fetchAccount, fetchNote, findUrl, importPosts, monidStatus, postsToMaterial, resolveAccount, saveCover, saveCovers } from './monid.js'
import { applyOps, newId } from './ops.js'
import { applyRevision, Producer } from './produce.js'
import { publicSettings, Settings, imageReady } from './settings.js'
import { cleanUp, collectRefs, emptyTrash, purgeExpiredTrash, scanOrphans, scanTrash } from './storage.js'
import { normalizeStyle, referenceExcerpt, stylePrompts } from './style.js'
import { dshHome, Store } from './store.js'
import { currentLang, platformName, tr, withLang } from './i18n.js'
import { localizeSamples, samplesNeedLocale } from './seed.js'
import { createVersionCheck } from './version.js'

const ASSETS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets')
const MAX_JSON = 4_000_000
const MAX_UPLOAD = 250_000_000
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime' }
const UPLOAD_EXT = Object.fromEntries(Object.entries(MIME).filter(([ext]) => ext !== '.jpeg').map(([ext, type]) => [type, ext]))

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readBuffer(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error(tr('内容太大')), { status: 413 })
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req) {
  const raw = await readBuffer(req, MAX_JSON)
  if (!raw.length) return {}
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw Object.assign(new Error(tr('请求不是有效的 JSON')), { status: 400 })
  }
}

/** 支持 Range，视频才能正常拖动和循环。 */
async function sendFile(req, res, file) {
  const type = MIME[extname(file).toLowerCase()]
  if (!type) return json(res, 404, { error: tr('不支持的文件类型') })
  let info
  try {
    info = await stat(file)
  } catch {
    return json(res, 404, { error: tr('文件不存在') })
  }
  res.setHeader('content-type', type)
  res.setHeader('accept-ranges', 'bytes')
  res.setHeader('cache-control', 'private, max-age=3600')
  res.setHeader('x-content-type-options', 'nosniff')
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]))
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1
    if (start >= info.size || start > end) {
      res.statusCode = 416
      res.setHeader('content-range', `bytes */${info.size}`)
      return res.end()
    }
    res.statusCode = 206
    res.setHeader('content-range', `bytes ${start}-${end}/${info.size}`)
    res.setHeader('content-length', end - start + 1)
    return createReadStream(file, { start, end }).pipe(res)
  }
  res.statusCode = 200
  res.setHeader('content-length', info.size)
  if (req.method === 'HEAD') return res.end()
  return createReadStream(file).pipe(res)
}

function engineLabel(ctx) {
  const info = modelInfo(ctx)
  return info ? info.label : null
}

/** 同一次故障只提醒一次，用人话说。原始错误放在模型状态的提示里。 */
function outageNotice(ctx, wasDown, fallback) {
  if (wasDown) return null
  return modelInfo(ctx) ? tr('模型暂时用不了，{fallback}。可以到设置里检查账号或密钥。', { fallback }) : tr('当前没有连接模型，{fallback}。', { fallback })
}

async function chatTurn(ctx, store, desk, body) {
  const message = String(body.message || '').trim()
  if (!message) throw Object.assign(new Error(tr('消息为空')), { status: 400 })
  const focusId = typeof body.focusId === 'string' ? body.focusId : undefined
  const mentions = Array.isArray(body.mentions)
    ? body.mentions.slice(0, 10).filter(m => m && typeof m.id === 'string' && typeof m.title === 'string')
    : []
  const state = await store.read()
  const snapshot = JSON.parse(JSON.stringify(state))
  let plan
  let engine = 'local'
  let notice = null
  const wasDown = modelStatus.ok === false
  try {
    const history = snapshot.chat.filter(row => (row.itemId ?? null) === (focusId ?? null))
    const { system, user } = chatPrompts(snapshot, message, { focusId, history, mentions })
    const editing = snapshot.items.find(row => row.id === focusId)?.production?.status === 'done'
    // T11：对话链路接思考等级——只在用户存了显式档位时传；settings.read() 很轻，每次现读（桌面/Web 可能同时改）
    const assistantSettings = await desk.settings.read()
    const { text, model } = await callModel(ctx, { system, user, maxTokens: editing ? 8000 : 2000, light: true, effort: assistantSettings.assistant?.effort || undefined, signal: AbortSignal.timeout(editing ? 240_000 : 90_000) })
    engine = model
    try {
      plan = extractJson(text)
      if (typeof plan.reply !== 'string') plan.reply = tr('处理好了。')
    } catch {
      // 模型只回了一段话时，当成普通回答，不算失败
      plan = { reply: text.trim().slice(0, 1200) || tr('我没有听懂，可以换个说法吗？'), ops: [] }
    }
  } catch {
    notice = outageNotice(ctx, wasDown, tr('先用本地规则处理'))
    plan = localIntent(snapshot, message, { focusId })
  }
  const settings = await desk.settings.read()
  const canDraw = desk.producer.ready(settings)
  // 只把真正改了数据的那一步放进撤销；问一句话不占撤销位
  const changed = await store.mutate(tr('对话：{text}', { text: message.slice(0, 18) }), (draft) => {
    const target = focusId ? draft.items.find(row => row.id === focusId) : null
    const production = target?.production?.status === 'done' ? target.production : null
    // 本地规则只会改灵感标题；有成稿时要改的是成稿标题
    const ops = (Array.isArray(plan.ops) ? plan.ops : []).map((op) => {
      if (production && op?.op === 'update_item' && op.id === focusId && typeof op.title === 'string') return { op: 'update_production', id: focusId, title: op.title }
      return op
    })
    const { receipts, errors } = applyOps(draft, ops)
    let targets = []
    if (production && plan.revise) {
      // 没接生图时，图不会重画，回执要说实话
      const revision = applyRevision(production, plan.revise, { canDraw })
      receipts.push(...revision.receipts.map(text => ({ text })))
      errors.push(...revision.errors)
      targets = canDraw ? revision.targets : []
    }
    return { receipts, errors, targets, done: Boolean(production) }
  })
  const result = await store.mutate('对话记录', (draft) => {
    const { receipts, errors, targets, done } = changed
    const at = new Date().toISOString()
    const itemId = focusId ?? undefined
    // 已经做好的成稿不会因为一句话被整篇重做，要重做请点「重新成稿」
    const actions = (Array.isArray(plan.actions) ? plan.actions : [])
      .filter(a => a && ['produce', 'open', 'nav'].includes(a.type))
      .filter(a => !(a.type === 'produce' && (done && a.id === focusId || draft.items.find(row => row.id === a.id)?.production?.status === 'done')))
    draft.chat.push({ id: newId('c'), at, role: 'user', text: message, mentions, itemId })
    const answer = { id: newId('c'), at, role: 'assistant', text: plan.reply, receipts, errors, engine, notice, undoable: receipts.length > 0, itemId }
    draft.chat.push(answer)
    draft.chat = draft.chat.slice(-300)
    return { answer, actions, targets, state: draft, modelOk: modelStatus.ok, modelError: modelStatus.error }
  }, { undoable: false })
  if (canDraw) {
    await Promise.all(result.targets.map(target => desk.producer.regenerate(focusId, target).catch(() => {})))
    return { ...result, state: await store.read() }
  }
  return result
}

async function extractStyle(ctx, store, body) {
  const urls = (Array.isArray(body.urls) ? body.urls : []).map(row => String(row).trim()).filter(Boolean).slice(0, 5)
  const parts = [String(body.text ?? '').trim()].filter(Boolean)
  const failures = []
  for (const url of urls) {
    try {
      const page = await harvestText(url)
      if (page.text.length >= 80) parts.push(`${page.title ?? ''}\n${page.text}`)
      else failures.push(tr('{url}：页面上几乎没有文字，可能需要登录', { url }))
    } catch (err) {
      failures.push(tr('{url}：{error}', { url, error: err.message }))
    }
  }
  const material = parts.join('\n\n---\n\n')
  if (material.length < 80) {
    throw Object.assign(new Error(failures.length ? tr('抓不到内容。{reason}。可以把内容直接贴进来。', { reason: failures[0] }) : tr('内容太少了，至少贴一段完整的文字')), { status: 400 })
  }
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 20) : ''
  const source = urls.length && parts.length === urls.length ? tr('链接') : urls.length ? tr('内容和链接') : tr('内容')
  return styleFromMaterial(ctx, store, { material, name, source, sourceUrls: urls, failures })
}

/** 提炼一张风格卡并设为当前风格。同一个账号再抓一次时更新原来那张。 */
async function styleFromMaterial(ctx, store, { material, name, source, sourceUrls = [], failures = [], accountKey = null }) {
  let style
  try {
    const { system, user } = stylePrompts(material, name)
    const { text } = await callModel(ctx, { system, user, maxTokens: 1500, light: true, signal: AbortSignal.timeout(120_000) })
    style = normalizeStyle(extractJson(text), name)
  } catch (err) {
    throw Object.assign(new Error(tr('提炼风格需要文字模型：{error}', { error: err.message })), { status: 502 })
  }
  return store.mutate(tr('提炼风格「{name}」', { name: style.name }), (draft) => {
    const existing = accountKey ? (draft.styles ?? []).find(row => row.accountKey === accountKey) : null
    const id = existing?.id ?? newId('st')
    const row = { id, ...style, reference: referenceExcerpt(material), source, sourceUrls, ...(accountKey ? { accountKey } : {}), createdAt: existing?.createdAt ?? new Date().toISOString() }
    draft.styles = existing ? draft.styles.map(entry => (entry.id === id ? row : entry)) : [row, ...(draft.styles ?? [])]
    draft.activeStyleId = id
    return { id, failures, state: draft }
  })
}

/** 导入用户自己的账号。钱花在 Monid 上，所以先把内容存好，提炼失败也不会白花。 */
async function importAccountRoute(ctx, store, desk, body) {
  if (desk.importing) throw Object.assign(new Error(tr('上一个账号还在导入，等它结束再试')), { status: 409 })
  desk.importing = true
  try {
    const account = await resolveAccount(body.text)
    const { posts, profile, cost } = await fetchAccount(account, desk.monid)
    const covers = await saveCovers(posts, account.platform, await store.read(), store.filesDir)
    const added = await store.mutate(tr('导入{platform}账号', { platform: platformName(account.platform) }), draft => importPosts(draft, { account, profile, posts, covers }).added)
    const nickname = profile.nickname || platformName(account.platform)
    let styleError = null
    const material = postsToMaterial(posts)
    if (material.length >= 80) {
      try {
        await styleFromMaterial(ctx, store, { material, name: nickname, source: tr('{platform}账号', { platform: platformName(account.platform) }), sourceUrls: [account.url], accountKey: `${account.platform}:${account.id}` })
      } catch (err) {
        styleError = err.message
      }
    } else {
      styleError = tr('这个账号的文字太少，提炼不出风格')
    }
    return { platform: account.platform, nickname, count: posts.length, added, cost, styleName: styleError ? null : nickname, styleError, state: await store.read() }
  } finally {
    desk.importing = false
  }
}

/**
 * 发布采集：贴一条已发布作品的链接，Monid 读取发布数据回填条目和复盘。
 * 钱花在 Monid 上，所以先把数据都拿稳了再一步写入；中途任何失败都是零写入。
 * @param {{fetchNote?: Function, saveCover?: Function}} [deps] - 测试时替换。
 */
export async function publishCollectRoute(ctx, store, desk, body, deps = {}) {
  const fetchNoteImpl = deps.fetchNote ?? fetchNote
  const saveCoverImpl = deps.saveCover ?? saveCover
  if (desk.collecting) throw Object.assign(new Error(tr('上一个采集还在进行，等它结束再试')), { status: 409 })
  desk.collecting = true
  try {
    const raw = String(body.url || '').trim()
    const state = await store.read()
    const item = state.items.find(row => row.id === body.itemId)
    if (!item) throw Object.assign(new Error(tr('没找到这条内容')), { status: 404 })
    const link = findUrl(raw) ?? raw
    if (!link) throw Object.assign(new Error(tr('没在内容里找到链接')), { status: 400 })
    // 平台白名单：只认已经接上的域名，短链域名也算
    let url
    try {
      url = new URL(link)
    } catch {
      throw Object.assign(new Error(tr('没在内容里找到链接')), { status: 400 })
    }
    const host = url.hostname.toLowerCase()
    const isXhs = ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn'].some(name => host === name || host.endsWith(`.${name}`))
    // SSRF 先于平台白名单：内网地址无论伪装成什么平台都拒绝
    try {
      await assertPublicUrl(link)
    } catch {
      throw Object.assign(new Error(tr('链接安全检查未通过')), { status: 400 })
    }
    if (!isXhs) throw Object.assign(new Error(tr('这个平台的按作品采集还没接，先支持小红书')), { status: 400 })
    const platform = '小红书'
    const note = await fetchNoteImpl(platform, link, desk.monid)
    const now = new Date().toISOString()
    // 封面只在条目还没有图时回填；落盘失败不阻断采集
    const needCover = !item.media && Boolean(note.coverUrl)
    const media = needCover ? await saveCoverImpl(note.coverUrl, store.filesDir) : null
    const mergedTags = [...new Set([...(item.tags ?? []), ...note.tags])]
    const tagsChanged = mergedTags.length !== (item.tags ?? []).length
    const metricDate = item.publishedAt || now
    const numbers = { likes: note.likeCount ?? undefined, comments: note.commentCount ?? undefined, shares: note.shareCount ?? undefined, saves: note.collectCount ?? undefined }
    const ops = [
      { op: 'update_item', id: item.id, url: note.canonicalUrl, platform, ...(needCover && media ? { media: { src: media } } : {}), ...(tagsChanged ? { tags: mergedTags } : {}) },
      { op: 'set_status', id: item.id, status: 'published' },
      // views 明确记「无」：小红书公开接口拿不到播放量，null = 删键不造数（add_metric 约定）
      { op: 'add_metric', itemId: item.id, platform, date: metricDate, views: null, ...numbers },
    ]
    const label = tr('采集发布数据：{t}', { t: note.title.slice(0, 18) })
    const added = await store.mutate(label, (draft) => {
      const { receipts, errors } = applyOps(draft, ops)
      receipts.push({
        text: tr('采集《{title}》发布数据：{likes} 赞 · {comments} 评 · {saves} 藏，花费 ${cost}',
          { title: note.title, likes: note.likeCount ?? 0, comments: note.commentCount ?? 0, saves: note.collectCount ?? 0, cost: note.cost }),
        engine: 'monid',
      })
      return { receipts, errors, state: draft }
    })
    return { state: added.state, title: note.title, likes: note.likeCount, comments: note.commentCount, saves: note.collectCount, shares: note.shareCount, cost: note.cost, added: added.receipts.length }
  } finally {
    desk.collecting = false
  }
}

async function addFromUrl(ctx, store, body) {
  const url = String(body.url || '').trim()
  const info = await harvest(url)
  const op = {
    op: 'add_item', kind: 'web', title: body.title || info.title || url, body: body.note || info.description || '', url: info.url, source: info.siteName, tags: Array.isArray(body.tags) ? body.tags : [],
    media: info.image ? { src: info.image } : null,
  }
  return store.mutate(tr('收藏《{title}》', { title: op.title.slice(0, 12) }), (draft) => {
    const { receipts, errors } = applyOps(draft, [op])
    return { receipts, errors, id: receipts[0]?.target, state: draft }
  })
}

async function refreshAccount(store, body) {
  const url = String(body.url || '').trim()
  const now = new Date().toISOString()
  let patch
  try {
    const info = await harvest(url)
    patch = { url: info.url, title: info.title ?? undefined, description: info.description ?? undefined, avatar: info.image ?? undefined, fetchedAt: now, fetchError: '', ...(info.followers ? { followers: info.followers } : {}) }
  } catch (err) {
    patch = { url, fetchedAt: now, fetchError: err.message }
  }
  return store.mutate(tr('更新账号档案'), (draft) => {
    const op = body.id ? { op: 'update_account', id: body.id, ...patch } : { op: 'add_account', platform: body.platform ?? '', handle: body.handle ?? '', ...patch }
    const { errors } = applyOps(draft, [op])
    return { state: draft, errors, fetchError: patch.fetchError || null }
  })
}

/** 撤销能找回的文件也算「活」：state 引用 ∪ 撤销栈快照引用。 */
async function liveRefs(store) {
  const state = await store.read()
  // getUndoRefs 已返回 Set；collectUndoRefs 只吃 {before,after}[]，别在这里二次套用
  return new Set([...collectRefs(state), ...(store.getUndoRefs?.() ?? [])])
}

/**
 * GET storage/stats：三行账目——在用（live 里真实存在于 files/ 的）/ 孤儿 / 回收站（含过期子集）。
 * @param {import('./store.js').Store} store
 */
export async function storageStatsRoute(store) {
  const now = new Date()
  const live = await liveRefs(store)
  const orphans = await scanOrphans(store.filesDir, live, now)
  const used = { bytes: 0, count: 0 }
  const orphan = { bytes: 0, count: 0 }
  for (const row of orphans) {
    orphan.bytes += row.size
    orphan.count += 1
  }
  for (const name of live) {
    try {
      const info = await stat(join(store.filesDir, name))
      used.bytes += info.size
      used.count += 1
    } catch { /* 引用还在、文件已被手工删掉：不往在用账目里算 */ }
  }
  return { used, orphan, trash: await scanTrash(store.filesDir, now) }
}

/**
 * POST storage/clean：孤儿挪回收站 + 清回收站过期项，然后按清理后的磁盘重算账目。
 * 文件操作不走 store.mutate：state 没变，没有可撤销的一步。
 * @param {import('./store.js').Store} store
 */
export async function storageCleanRoute(store) {
  const now = new Date()
  const live = await liveRefs(store)
  const orphans = await scanOrphans(store.filesDir, live, now)
  const cleaned = await cleanUp(store.filesDir, orphans, now)
  const { used, trash } = await storageStatsRoute(store)
  return { ...cleaned, used, trash }
}

/**
 * POST storage/empty-trash：清空回收站（物理删除 .trash 全部文件，无视 30 天）。
 * 前端有二次确认弹窗；按清理后的磁盘重算账目（回收站归零）。
 * @param {import('./store.js').Store} store
 */
export async function storageEmptyTrashRoute(store) {
  const purged = await emptyTrash(store.filesDir)
  const { used, trash } = await storageStatsRoute(store)
  return { ...purged, used, trash }
}

async function handleUpload(req, store, res) {
  const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  const ext = UPLOAD_EXT[type]
  if (!ext) return json(res, 415, { error: tr('不支持这种文件：{type}', { type: type || tr('未知') }) })
  const buffer = await readBuffer(req, MAX_UPLOAD)
  await store.read()
  const name = `${newId('f')}${ext}`
  await writeFile(join(store.filesDir, name), buffer)
  return json(res, 200, { src: `media-desk/files/${name}`, kind: type.startsWith('video/') ? 'video' : 'image' })
}

async function route(ctx, store, desk, req, res) {
  const url = new URL(req.url || '/', 'http://local')
  const path = url.pathname.replace(/^\/media-desk\/?/, '')
  const method = req.method || 'GET'

  if ((method === 'GET' || method === 'HEAD') && path.startsWith('assets/')) {
    const name = path.slice('assets/'.length)
    if (!/^[\w.-]+$/.test(name)) return json(res, 400, { error: tr('路径无效') })
    return sendFile(req, res, join(ASSETS_DIR, name))
  }
  if ((method === 'GET' || method === 'HEAD') && path.startsWith('files/')) {
    const name = path.slice('files/'.length)
    if (!/^[\w.-]+$/.test(name)) return json(res, 400, { error: tr('路径无效') })
    await store.read()
    return sendFile(req, res, join(store.filesDir, name))
  }
  if (method === 'GET') {
    if (path === 'state') {
      if (!desk.settled) { desk.settled = true; await desk.producer.settleAll().catch(() => {}) }
      let state = await store.read()
      // 示例数据跟着界面语言走；用户自己的内容不动
      if (samplesNeedLocale(state, currentLang())) state = await store.mutate('', draft => (localizeSamples(draft, currentLang()), draft), { undoable: false })
      return json(res, 200, { state, model: engineLabel(ctx), modelOk: modelStatus.ok, modelError: modelStatus.error, canUndo: store.undo.length > 0 })
    }
    if (path === 'production') {
      const id = url.searchParams.get('id') ?? ''
      await desk.producer.settle(id)
      const state = await store.read()
      const item = state.items.find(row => row.id === id)
      return json(res, 200, { production: item?.production ?? null, status: item?.status, live: desk.producer.status(id) })
    }
    if (path === 'settings') return json(res, 200, { ...publicSettings(await desk.settings.read(), Boolean(imageTool(ctx))), defaultExportDir: defaultExportDir() })
    if (path === 'models') {
      // 列出 Harness 里已接的提供方和它们公布的模型，给工作台的助手模型选择器用。
      // T11：每模型附 efforts（思考档位）；resolveModel 是本地配置解析，单模型失败只降级该模型的 efforts，不拖垮接口
      const llm = ctx.get('llm')
      const providers = llm ? await llm.listProviders() : []
      const settled = await Promise.allSettled(providers.map(async p => ({
        provider: p.id, name: p.name,
        models: await Promise.all((await llm.listModels(p.id)).map(async m => {
          try {
            const info = await llm.resolveModelInfo(p.id, m.id)
            return { id: m.id, name: m.name || m.id, efforts: info?.reasoning?.efforts ?? null }
          } catch (err) {
            if (process.env.MEDIA_DESK_DEBUG) console.log('[T11 debug] resolveModelInfo failed:', m.id, err?.message)
            return { id: m.id, name: m.name || m.id, efforts: null }
          }
        })),
      })))
      return json(res, 200, {
        providers: settled.filter(r => r.status === 'fulfilled').map(r => r.value).filter(p => p.models.length),
        default: defaultSelection(ctx),
        current: assistantModelOverride(),
      })
    }
    if (path === 'insights') return json(res, 200, computeInsights(await store.read()))
    if (path === 'monid/status') return json(res, 200, await monidStatus(desk.monid))
    if (path === 'storage/stats') return json(res, 200, await storageStatsRoute(store))
    if (path === 'version') return json(res, 200, await desk.versionCheck.read())
    return json(res, 404, { error: tr('接口不存在') })
  }
  if (method !== 'POST') return json(res, 405, { error: tr('不支持的方法') })

  // 所有写操作都拒绝跨站请求。
  // 0.3.0 桌面端：页面从 dsh-app:// 协议加载，Chromium 判发出的请求为 cross-site——
  // 带 dsh-app:// Origin 的视为桌面 webview 自身（宿主 peer 鉴权已过），豁免。
  if (!isCrossSiteWriteAllowed(req)) return json(res, 403, { error: tr('拒绝跨站请求') })

  if (path === 'upload') return handleUpload(req, store, res)
  const body = await readJson(req)
  switch (path) {
    case 'ops': {
      const label = typeof body.label === 'string' ? body.label : tr('操作')
      const result = await store.mutate(label, (draft) => {
        const applied = applyOps(draft, body.ops)
        return { ...applied, state: draft }
      }, { undoable: body.undoable !== false })
      return json(res, 200, result)
    }
    case 'undo': {
      const label = await store.undoLast()
      return json(res, 200, { label, state: await store.read(), canUndo: store.undo.length > 0 })
    }
    case 'chat': return json(res, 200, await chatTurn(ctx, store, desk, body))
    case 'chat/clear': {
      const state = await store.mutate('清空对话', (draft) => { draft.chat = []; return draft }, { undoable: false })
      return json(res, 200, { state })
    }
    case 'produce': {
      const started = await desk.producer.start(String(body.id), { withImages: body.withImages })
      return json(res, 200, { started, state: await store.read() })
    }
    case 'produce/cancel':
      await desk.producer.cancel(String(body.id))
      return json(res, 200, { ok: true })
    case 'produce/regen':
      await desk.producer.regenerate(String(body.id), body.target)
      return json(res, 200, { state: await store.read() })
    case 'produce/save': {
      const settings = await desk.settings.read()
      const state = await store.read()
      const item = state.items.find(row => row.id === body.id)
      if (!item?.production?.article) return json(res, 400, { error: tr('还没有可以保存的成稿') })
      await store.read()
      // 视频封面由浏览器合成（画面叠大字），这里只接受 JPEG
      const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(body.videoCover ?? '')
      const videoCover = match ? Buffer.from(match[1], 'base64') : null
      if (videoCover && !(videoCover[0] === 0xff && videoCover[1] === 0xd8)) return json(res, 400, { error: tr('封面不是有效的图片') })
      const saved = await saveProduction(item.production, { filesDir: store.filesDir, exportDir: resolveExportDir(settings.exportDir), videoCover })
      const next = await store.mutate('保存成稿', (draft) => {
        const target = draft.items.find(row => row.id === body.id)
        if (target?.production) {
          target.production.savedPath = saved.path
          target.production.savedHashes = saved.hashes
          target.production.savedAt = new Date().toISOString()
        }
        return draft
      }, { undoable: false })
      return json(res, 200, { ...saved, state: next })
    }
    case 'produce/reveal': {
      // 路径只取自保存记录，不接受请求里传来的路径
      const state = await store.read()
      const path = state.items.find(row => row.id === body.id)?.production?.savedPath
      if (!path) return json(res, 400, { error: tr('还没有保存过') })
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open'
      execFile(command, [path], () => {})
      return json(res, 200, { path })
    }
    case 'style/extract': return json(res, 200, await extractStyle(ctx, store, body))
    case 'monid/import': return json(res, 200, await importAccountRoute(ctx, store, desk, body))
    case 'publish-collect': return json(res, 200, await publishCollectRoute(ctx, store, desk, body))
    case 'storage/clean': return json(res, 200, await storageCleanRoute(store))
    case 'storage/empty-trash': return json(res, 200, await storageEmptyTrashRoute(store))
    case 'settings': {
      const before = modelInfo(ctx)
      const updated = await desk.settings.update(body)
      setAssistantModel(updated.assistant)
      const after = modelInfo(ctx)
      // 换了模型，上一个模型的失败状态不再算数。
      // T11：effort 变更故意不参与比较、不重置失败状态——思考档位不影响模型可用性
      if (before?.provider !== after?.provider || before?.model !== after?.model) Object.assign(modelStatus, { ok: null, error: null })
      return json(res, 200, { ...publicSettings(updated, Boolean(imageTool(ctx))), defaultExportDir: defaultExportDir(), assistantEffective: modelInfo(ctx)?.label ?? null })
    }
    case 'settings/test': {
      const settings = await desk.settings.read()
      if (!desk.producer.ready(settings)) return json(res, 400, { error: tr(settings.image.source === 'tool' ? '未找到订阅生图工具，或默认执行器不支持直接调用；请检查插件和执行器后刷新工作台' : '先填好接口地址、模型和密钥') })
      await store.read()
      const { buffer, ext } = await desk.producer.generate(settings.image, 'A single paper boat on calm water, black and white pencil line art sketch, plain white paper background, no text.')
      const name = `${newId('t')}${ext}`
      await writeFile(join(store.filesDir, name), buffer)
      return json(res, 200, { src: `media-desk/files/${name}` })
    }
    case 'capture-url': return json(res, 200, await addFromUrl(ctx, store, body))
    case 'account/refresh': return json(res, 200, await refreshAccount(store, body))
    case 'skills/learn': {
      const proposals = proposeRules(await store.read())
      if (!proposals.length) return json(res, 200, { added: 0, state: await store.read() })
      const state = await store.mutate(tr('从数据中学习'), (draft) => {
        // 只用示例数据算出来的建议也算示例，清空示例时一起清掉，也不会被导出
        const fromSamples = !draft.metrics.some(metric => !metric.sample)
        const { receipts } = applyOps(draft, proposals.map(row => ({ op: 'add_skill', ...row, status: 'proposed' })))
        if (fromSamples) for (const receipt of receipts) { const skill = draft.skills.find(row => row.id === receipt?.target); if (skill) skill.sample = true }
        return draft
      })
      return json(res, 200, { added: proposals.length, state })
    }
    case 'skills/export': {
      const state = await store.read()
      const result = await exportSkill(state, dshHome())
      const next = await store.mutate('导出 Skill', (draft) => {
        applyOps(draft, draft.skills.filter(s => !s.sample && s.status === 'active').map(s => ({ op: 'update_skill', id: s.id, status: 'exported' })))
        return draft
      }, { undoable: false })
      return json(res, 200, { ...result, state: next })
    }
    default: return json(res, 404, { error: tr('接口不存在') })
  }
}

/**
 * Web 服务不会替插件路由鉴权，所以每个请求都要自己走一遍 Host/Origin 和登录凭证检查。
 * 拿不到鉴权服务时一律拒绝。
 * 0.3.0 起 webserver 默认 auth:'required'，peer 作为 handler 第三参传入（插件自研检查只需认 owner）；
 * 老版本 handler 没有 peer——走原 connection.requestRejection。
 * @param {object} ctx - Cordis 上下文。
 * @param {{headers: object}} req - HTTP 请求。
 * @returns {number|undefined} 拒绝时的状态码；可以继续时为 undefined。
 */
export function requestRejection(ctx, req) {
  const connection = ctx.get('connection')
  if (typeof connection?.requestRejection === 'function') return connection.requestRejection({ headers: req.headers })
  if (typeof connection?.admit === 'function') {
    // 0.3.x 兜底（webserver 未传 peer 的注册形态）：admit 返回 {rejection} 或 {peer}
    const admission = connection.admit({ headers: req.headers })
    return admission && 'rejection' in admission ? admission.rejection : undefined
  }
  return 403
}

/**
 * 单请求鉴权：0.3.0 宿主鉴权后把 peer 作为 handler 末参传入，插件只放行 owner；
 * 老版本没有 peer，仍走原 requestRejection/admit 双轨。
 * @param {object} ctx - Cordis 上下文。
 * @param {{headers: object}} req - HTTP 请求。
 * @param {object} [peer] - 0.3.0 宿主传入的 PeerScope。
 * @returns {number|undefined} 拒绝时的状态码；可以继续时为 undefined。
 */
export function authorizeRequest(ctx, req, peer) {
  if (peer) return peer.principal?.kind === 'owner' ? undefined : 403
  return requestRejection(ctx, req)
}

/**
 * 写请求跨站保护：无 sec-fetch-site / same-origin / none 放行；
 * 其它值仅当 Origin 是 dsh-app:// 前缀（桌面 webview）时豁免。Origin 不能单独作为鉴权。
 * @param {{headers: object}} req - HTTP 请求。
 * @returns {boolean} 是否允许继续处理写请求。
 */
export function isCrossSiteWriteAllowed(req) {
  const site = req.headers?.['sec-fetch-site']
  if (!site || site === 'same-origin' || site === 'none') return true
  const origin = req.headers?.origin
  return typeof origin === 'string' && origin.startsWith('dsh-app://')
}

export const name = 'dsh-media-desk'

export default {
  inject: ['webServer', 'connection'],
  apply(ctx) {
    const store = new Store()
    const settings = new Settings(store.root)
    const producer = new Producer({
      store, settings, callText: options => callModel(ctx, options),
      ready: saved => imageReady(saved, Boolean(imageTool(ctx))),
      generate: (image, prompt, options) => image.source === 'tool' ? generateToolImage(ctx, image, prompt, options) : generateImage(image, prompt, options),
    })
    const monid = createMonidRunner()
    const desk = { settings, producer, monid, versionCheck: createVersionCheck() }
    // 启动时恢复用户在工作台里选过的助手模型
    settings.read().then(saved => setAssistantModel(saved.assistant)).catch(() => {})
    // 启动自动清回收站过期项（只清 .trash，不碰孤儿）；静默失败不挡启动
    purgeExpiredTrash(store.filesDir, new Date()).catch(() => {})
    ctx.effect(() => ctx.webServer.register({
      kind: 'prefix',
      path: '/media-desk',
      handler: async (req, res, peer) => {
        try {
          // 0.3.0 webserver 默认 auth:'required'：peer 已由宿主鉴权（desktop = owner principal）。
          // 老版本无第三参且 peer undefined——走自研 requestRejection（connection.requestRejection 或 admit）。
          const rejection = authorizeRequest(ctx, req, peer)
          if (rejection) {
            json(res, rejection, { error: tr('未授权') })
            return
          }
          await withLang(req.headers['x-media-desk-lang'], () => route(ctx, store, desk, req, res))
        } catch (err) {
          if (res.headersSent) {
            res.end()
            return
          }
          json(res, err.status || 500, { error: err.message })
        }
      },
    }), 'dsh-media-desk: /media-desk routes')
  },
}
