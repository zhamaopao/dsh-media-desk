import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { callModel, extractJson, fallbackArticle, fallbackPlan } from '../src/ai.js'
import { assertPublicUrl, harvest, harvestText } from '../src/harvest.js'
import { activeStyle, normalizeStyle, stylePrompts, styleToVoice } from '../src/style.js'
import { articlePrompts, planPrompts } from '../src/ai.js'
import { mergedMaterial } from '../src/ai.js'
import { migrateState } from '../src/seed.js'
import plugin, { authorizeRequest, isCrossSiteWriteAllowed, requestRejection, sendFile } from '../src/host.js'
import { Writable } from 'node:stream'
import { localIntent, parseWhen } from '../src/intents.js'
import { computeInsights, exportSkill, proposeRules } from '../src/learn.js'
import { applyOps } from '../src/ops.js'
import { buildSeed } from '../src/seed.js'
import { Store } from '../src/store.js'
import { generateImage } from '../src/images.js'
import { applyRevision, normalizePlan, Producer } from '../src/produce.js'
import { saveProduction, resolveExportDir } from '../src/export.js'
import { chatPrompts, mentionMaterial } from '../src/ai.js'
import { parseShotRule, detectTemplateMode, countMaterialImages, guessMode } from '../src/ai.js'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { publicSettings, Settings } from '../src/settings.js'
import { stat } from 'node:fs/promises'

const NOW = new Date('2026-10-31T15:00:00+08:00') // 周六

function seed() {
  return buildSeed(NOW)
}

test('parseWhen 解析常见中文时间', () => {
  const at = (text) => {
    const d = parseWhen(text, NOW)
    return d && [d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]
  }
  assert.deepEqual(at('明晚8点'), [11, 1, 20, 0])
  assert.deepEqual(at('后天上午九点半'), [11, 2, 9, 30])
  assert.deepEqual(at('11月3日 20:00'), [11, 3, 20, 0])
  assert.deepEqual(at('下周三'), [11, 4, 20, 0])
  assert.equal(parseWhen('没有时间的一句话', NOW), null)
})

test('localIntent 记灵感', () => {
  const plan = localIntent(seed(), '记一下：地铁上看到的广告牌文案很好', { now: NOW })
  assert.equal(plan.ops[0].op, 'add_item')
  assert.match(plan.ops[0].body, /^地铁/)
  assert.match(plan.ops[0].title, /^地铁/)
  for (const said of ['记下：同一句话', '记：同一句话', '灵感：同一句话', '加个灵感：同一句话']) {
    assert.equal(localIntent(seed(), said, { now: NOW }).ops[0].body, '同一句话', said)
  }
})

test('localIntent 用书名号定位并排期', () => {
  const state = seed()
  const plan = localIntent(state, '把《慢写》排到明晚8点 小红书', { now: NOW })
  const op = plan.ops[0]
  assert.equal(op.op, 'schedule_item')
  assert.equal(op.platform, '小红书')
  assert.equal(state.items.find(i => i.id === op.id).title.startsWith('慢写'), true)
})

test('localIntent 找不到对象时不乱改', () => {
  const plan = localIntent(seed(), '把《完全不存在的内容abc》排到明晚8点', { now: NOW })
  assert.equal(plan.ops.length, 0)
})

test('localIntent 成文、脚本、分镜都走一键成稿，这篇指向当前选中', () => {
  const state = seed()
  for (const said of ['把这篇写成脚本', '把这篇成稿', '给这篇画分镜']) {
    assert.deepEqual(localIntent(state, said, { now: NOW, focusId: 'seed_2' }).actions, [{ type: 'produce', id: 'seed_2' }], said)
  }
})

test('applyOps 拒绝未知操作和原型链上的名字', () => {
  const state = seed()
  const { errors } = applyOps(state, [{ op: 'constructor' }, { op: 'rm_rf' }])
  assert.equal(errors.length, 2)
})

test('applyOps 过滤非法字段和危险媒体地址', () => {
  const state = seed()
  const { receipts } = applyOps(state, [{ op: 'add_item', title: 'x', media: { src: 'javascript:alert(1)' }, url: 'javascript:alert(1)', status: 'nope', evil: 1 }])
  const item = state.items.find(i => i.id === receipts[0].target)
  assert.equal(item.media, undefined)
  assert.equal(item.url, undefined)
  assert.equal(item.status, 'idea')
  assert.equal(item.evil, undefined)
})

test('applyOps 部分失败不影响其余操作', () => {
  const state = seed()
  const { receipts, errors } = applyOps(state, [{ op: 'set_status', id: 'nope', status: 'draft' }, { op: 'set_status', id: 'seed_2', status: 'draft' }])
  assert.equal(errors.length, 1)
  assert.equal(receipts.length, 1)
  assert.equal(state.items.find(i => i.id === 'seed_2').status, 'draft')
})

test('删除父卡片时子卡片接到上一级', () => {
  const state = seed()
  applyOps(state, [{ op: 'update_item', id: 'seed_2', parentId: 'seed_1' }, { op: 'update_item', id: 'seed_3', parentId: 'seed_2' }, { op: 'delete_item', id: 'seed_2' }])
  assert.equal(state.items.find(i => i.id === 'seed_3').parentId, 'seed_1')
})

test('clear_samples 清空示例但保留用户内容', () => {
  const state = seed()
  applyOps(state, [{ op: 'add_item', title: '我自己的' }, { op: 'clear_samples' }])
  assert.deepEqual(state.items.map(i => i.title), ['我自己的'])
  assert.equal(state.metrics.length, 0)
})

test('Store 持久化、撤销，并能感知另一进程的写入', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const a = new Store(dir)
    const before = (await a.read()).items.length
    await a.mutate('add', s => applyOps(s, [{ op: 'add_item', title: '新灵感' }]))
    assert.equal((await a.read()).items.length, before + 1)
    assert.equal(await a.undoLast(), 'add')
    assert.equal((await a.read()).items.length, before)

    const b = new Store(dir)
    await b.mutate('b', s => applyOps(s, [{ op: 'add_item', title: '来自桌面端' }]))
    assert.equal((await a.read()).items[0].title, '来自桌面端')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('extractJson 容忍代码块和前后说明', () => {
  assert.deepEqual(extractJson('好的：\n```json\n{"a":1}\n```\n完成'), { a: 1 })
  assert.deepEqual(extractJson('结果是 [1,2] 。'), [1, 2])
  assert.throws(() => extractJson('没有结构'))
})

test('降级生成的内容明确标注未连接模型', () => {
  const state = seed()
  assert.match(fallbackArticle(state, state.items[0]), /没有连上文字模型/)
  const plan = fallbackPlan(state.items[0], '## 甲\n## 乙', { imageCount: 2, shotCount: 6 })
  assert.equal(plan.images.length, 2)
  assert.equal(plan.shots.length, 6)
})

test('proposeRules 基于数据提案，已有规则不重复', () => {
  const state = seed()
  const first = proposeRules(state)
  assert.ok(first.length > 0)
  assert.ok(first.every(p => p.evidence))
  applyOps(state, first.map(p => ({ op: 'add_skill', ...p })))
  assert.equal(proposeRules(state).length, 0)
})

test('proposeRules 没有数据时不提案', () => {
  const state = seed()
  state.metrics = []
  assert.equal(proposeRules(state).length, 0)
})

test('computeInsights 演示累计快照与独立平台汇总一致，跨日差值不冒充每日新增', () => {
  const state = seed()
  const data = computeInsights(state)
  assert.equal(data.top.reduce((a, b) => a + b.views, 0), data.views)
  assert.ok(data.daily.every(row => row.views === null && row.partial))
  assert.ok(data.timeline.reasons['cross-day'] > 0)
  assert.ok(state.metrics.every(row => row.semantics === 'cumulative' && row.source === 'demo'))
  assert.equal(data.platforms.reduce((a, b) => a + b.views, 0), data.views)
})

test('requestRejection 没有鉴权服务时拒绝，有服务时听它的', () => {
  const req = { headers: { cookie: 'x' } }
  assert.equal(requestRejection({ get: () => undefined }, req), 403)
  assert.equal(requestRejection({ get: () => ({ requestRejection: () => 401 }) }, req), 401)
  let seen = null
  const allowed = requestRejection({ get: () => ({ requestRejection: (r) => { seen = r; return undefined } }) }, req)
  assert.equal(allowed, undefined)
  assert.equal(seen.headers, req.headers)
})

test('requestRejection 0.3.0 admit 双轨：上游 2.9.0 起废弃 admit 兜底（宿主认证唯一可信），仅 requestRejection 轨保留', () => {
  const req = { headers: { cookie: 'x' } }
  // 0.2.x：connection.requestRejection 存在 → 透传（fork 兼容轨）
  assert.equal(requestRejection({ get: () => ({ requestRejection: () => 401 }) }, req), 401)
  // admit-only 形态已废弃：绝不二次鉴权，无 peer 直接 403（上游 2.9.0 契约，test:357 同语义）
  assert.equal(requestRejection({ get: () => ({ admit: () => ({ rejection: 401 }) }) }, req), 403)
  assert.equal(requestRejection({ get: () => ({}) }, req), 403)
})

test('authorizeRequest：owner peer 放行，非 owner（含缺 principal）一律 403，无 peer 走旧 requestRejection/admit', () => {
  const req = { headers: { cookie: 'x' } }
  const legacy = { get: () => ({ requestRejection: () => undefined }) }
  // 0.3.0：有 peer 只认 owner，不再询问 connection
  assert.equal(authorizeRequest(legacy, req, { principal: { kind: 'owner' } }), undefined)
  assert.equal(authorizeRequest({ get: () => ({ requestRejection: () => 401 }) }, req, { principal: { kind: 'owner' } }), undefined)
  assert.equal(authorizeRequest(legacy, req, { principal: { kind: 'user' } }), 403)
  assert.equal(authorizeRequest(legacy, req, { principal: {} }), 403)
  assert.equal(authorizeRequest(legacy, req, { principal: undefined }), 403)
  assert.equal(authorizeRequest(legacy, req, {}), 403)
  // 无 peer：与 requestRejection 逐字一致（requestRejection 透传 / admit 已废弃 / 无服务拒绝）
  assert.equal(authorizeRequest({ get: () => ({ requestRejection: () => 401 }) }, req), 401)
  assert.equal(authorizeRequest(legacy, req), undefined)
  assert.equal(authorizeRequest({ get: () => ({ admit: () => ({ rejection: 403 }) }) }, req), 403)
  assert.equal(authorizeRequest({ get: () => undefined }, req), 403)
})

test('isCrossSiteWriteAllowed：缺省/same-origin/none 与 dsh-app:// Origin 放行，其它跨站拒绝', () => {
  const allowed = headers => isCrossSiteWriteAllowed({ headers })
  assert.equal(allowed({}), true)
  assert.equal(allowed({ 'sec-fetch-site': 'same-origin' }), true)
  assert.equal(allowed({ 'sec-fetch-site': 'none' }), true)
  assert.equal(allowed({ 'sec-fetch-site': 'cross-site', origin: 'dsh-app://desktop' }), true)
  assert.equal(allowed({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' }), false)
  assert.equal(allowed({ 'sec-fetch-site': 'cross-site' }), false)
  // 其它非安全值同样拒绝；Origin 必须真的是 dsh-app:// 前缀
  assert.equal(allowed({ 'sec-fetch-site': 'same-site' }), false)
  assert.equal(allowed({ 'sec-fetch-site': 'cross-site', origin: 'https://dsh-app.example' }), false)
  assert.equal(allowed({ 'sec-fetch-site': 'cross-site', origin: 'dsh-app://' }), true)
  assert.equal(isCrossSiteWriteAllowed({}), true)
})

async function hostPluginFixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-host-'))
  const beforeHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    let handler = null
    const legacy = { rejection: undefined, calls: 0 }
    const ctx = {
      // 0.2.x 形态：connection.requestRejection；无 tools 时 imageTool 返回 null（不联网/不真实生图）
      get: name => name === 'connection'
        ? { requestRejection: () => { legacy.calls += 1; return legacy.rejection } }
        : undefined,
      effect: fn => fn(),
      webServer: { register: options => { handler = options.handler } },
    }
    plugin.apply(ctx)
    assert.equal(typeof handler, 'function')
    await run({ handler, legacy, dir })
  } finally {
    if (beforeHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = beforeHome
    await rm(dir, { recursive: true, force: true })
  }
}

function callHost(handler, { method = 'GET', path, headers = {}, body, peer }) {
  return new Promise((resolve, reject) => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    let bodyReads = 0
    const res = {
      statusCode: 0,
      headersSent: false,
      headers: {},
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      end(raw) {
        this.headersSent = true
        try {
          resolve({ status: this.statusCode, headers: this.headers, body: raw ? JSON.parse(raw) : null, bodyReads })
        } catch (err) {
          reject(err)
        }
      },
    }
    const req = {
      method,
      url: `/media-desk/${path}`,
      headers,
      async *[Symbol.asyncIterator]() {
        bodyReads += 1
        for (const chunk of chunks) yield chunk
      },
    }
    Promise.resolve(handler(req, res, peer)).catch(reject)
  })
}

test('plugin.apply 接线：owner peer 放行、非 owner 403、无 peer 走旧鉴权；跨站写只豁免 dsh-app://', async () => {
  await hostPluginFixture(async ({ handler, legacy }) => {
    const owner = { principal: { kind: 'owner' } }
    const asJson = res => assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
    const getSettings = peer => callHost(handler, { method: 'GET', path: 'settings', headers: { 'sec-fetch-site': 'same-origin' }, peer })

    // owner peer：200 JSON，进入 route 读到默认设置，不触碰旧 connection 鉴权
    let res = await getSettings(owner)
    assert.equal(res.status, 200)
    asJson(res)
    assert.equal(res.body.image.source, 'http')
    assert.equal(res.body.imageToolAvailable, false)
    assert.equal(legacy.calls, 0)

    // 非 owner（含缺 principal）：403 未授权，不进入 route/store
    for (const peer of [{ principal: { kind: 'user' } }, { principal: {} }, { principal: undefined }, {}]) {
      res = await getSettings(peer)
      assert.equal(res.status, 403)
      asJson(res)
      assert.deepEqual(res.body, { error: '未授权' })
    }
    assert.equal(legacy.calls, 0, '带 peer 时不回落旧鉴权')

    // 无 peer：走旧 requestRejection（fake 可控制放行/拒绝）
    res = await getSettings(undefined)
    assert.equal(res.status, 200)
    assert.equal(legacy.calls, 1)
    legacy.rejection = 401
    res = await getSettings(undefined)
    assert.equal(res.status, 401)
    asJson(res)
    assert.deepEqual(res.body, { error: '未授权' })
    assert.equal(legacy.calls, 2)
    // owner peer 不受旧鉴权结果影响
    res = await getSettings(owner)
    assert.equal(res.status, 200)
    assert.equal(legacy.calls, 2)
    legacy.rejection = undefined

    const postProbe = (headers, peer = owner) => callHost(handler, { method: 'POST', path: '__t07_probe__', headers, body: {}, peer })

    // 桌面 webview：cross-site + dsh-app:// 越过 CSRF，进入分发；未匹配探测路径得到 404（不是 403）
    res = await postProbe({ 'sec-fetch-site': 'cross-site', origin: 'dsh-app://desktop' })
    assert.equal(res.status, 404)
    asJson(res)
    assert.deepEqual(res.body, { error: '接口不存在' })
    assert.equal(res.bodyReads, 1, '已进入 route 并读请求体')

    // 恶意跨站 Origin / 缺 Origin 的 cross-site：403 拒绝跨站请求且不进入分发（不读请求体）
    for (const headers of [
      { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' },
      { 'sec-fetch-site': 'cross-site' },
    ]) {
      res = await postProbe(headers)
      assert.equal(res.status, 403)
      asJson(res)
      assert.deepEqual(res.body, { error: '拒绝跨站请求' })
      assert.equal(res.bodyReads, 0, 'CSRF 在分发/读请求体之前拦截')
    }

    // 无头 / 同源 / none 写请求保持放行，照常进入分发
    for (const headers of [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'none' }, {}]) {
      res = await postProbe(headers)
      assert.equal(res.status, 404)
      assert.deepEqual(res.body, { error: '接口不存在' })
      assert.equal(res.bodyReads, 1)
    }

    // 顺序：先鉴权再判 CSRF。非 owner 带 dsh-app 跨站 Origin 得到 未授权，而不是 拒绝跨站请求
    res = await postProbe({ 'sec-fetch-site': 'cross-site', origin: 'dsh-app://desktop' }, { principal: { kind: 'user' } })
    assert.equal(res.status, 403)
    assert.deepEqual(res.body, { error: '未授权' })
    assert.equal(res.bodyReads, 0)
  })
})

test('新版只接受宿主已认证的 peer，凭据失效或缺失时拒绝', () => {
  const req = { headers: { cookie: 'x' } }
  const ctx = { get: () => ({ admit: () => assert.fail('不要二次鉴权') }) }
  const controller = new AbortController()
  const peer = { signal: controller.signal }
  assert.equal(requestRejection(ctx, req), 403)
  assert.equal(requestRejection(ctx, req, peer), undefined)
  controller.abort()
  assert.equal(requestRejection(ctx, req, peer), 401)
})

test('exportSkill 不导出示例规则和示例人物', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-skill-'))
  try {
    const state = seed()
    await assert.rejects(exportSkill(state, dir), /示例规则和模板不会被导出/)
    applyOps(state, [{ op: 'add_skill', name: '我的规则', rule: '标题不超过 20 字', status: 'active' }])
    const result = await exportSkill(state, dir)
    assert.equal(result.rules, 1)
    const body = await readFile(result.path, 'utf8')
    assert.match(body, /^---\nname: media-desk-voice\n/)
    assert.match(body, /我的规则/)
    assert.doesNotMatch(body, /开头先给数字/)
    assert.doesNotMatch(body, /想入门的小林/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('assertPublicUrl 拒绝本机和内网地址', async () => {
  for (const url of ['http://localhost:3000', 'http://127.0.0.1', 'http://10.0.0.1', 'http://192.168.1.1', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'file:///etc/passwd']) {
    await assert.rejects(assertPublicUrl(url), url)
  }
})

test('harvest 解析元信息，并拦截跳转到内网', async () => {
  const page = '<html><head><title>备用标题</title><meta property="og:title" content="主页 &amp; 档案"><meta name="description" content="粉丝 1.2万"><meta property="og:image" content="/a.jpg"></head></html>'
  const ok = async () => new Response(page, { headers: { 'content-type': 'text/html' } })
  const info = await harvest('https://93.184.216.34/u', ok)
  assert.equal(info.title, '主页 & 档案')
  assert.equal(info.image, 'https://93.184.216.34/a.jpg')
  assert.equal(info.followers, 12000)

  const redirect = async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } })
  await assert.rejects(harvest('https://93.184.216.34/u', redirect), /本机|内网/)
})

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const IMAGE = { baseUrl: 'https://img.example/v1', model: 'm', apiKey: 'secret-key-1234', size: '1536x1024', quality: '', extra: '{"output_format":"jpeg"}' }

test('generateImage 发送标准请求，支持 b64 和 images[0].url 两种返回', async () => {
  const calls = []
  const b64 = async (url, init) => {
    calls.push([String(url), init])
    return new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }), { status: 200 })
  }
  const one = await generateImage(IMAGE, 'p', { fetchImpl: b64 })
  assert.equal(one.ext, '.png')
  assert.equal(calls[0][0], 'https://img.example/v1/images/generations')
  assert.equal(calls[0][1].headers.authorization, 'Bearer secret-key-1234')
  assert.deepEqual(JSON.parse(calls[0][1].body), { model: 'm', prompt: 'p', n: 1, size: '1536x1024', output_format: 'jpeg' })

  const viaUrl = async (url) => (String(url).endsWith('/generations')
    ? new Response(JSON.stringify({ images: [{ url: 'https://93.184.216.34/a.png' }] }))
    : new Response(PNG))
  assert.equal((await generateImage(IMAGE, 'p', { fetchImpl: viaUrl })).ext, '.png')
})

test('generateImage 拒绝内网下载地址、非图片内容，报错里不带密钥', async () => {
  const internal = async () => new Response(JSON.stringify({ data: [{ url: 'http://127.0.0.1/x.png' }] }))
  await assert.rejects(generateImage(IMAGE, 'p', { fetchImpl: internal }), /本机|内网/)
  const html = async () => new Response(JSON.stringify({ data: [{ b64_json: Buffer.from('<html>').toString('base64') }] }))
  await assert.rejects(generateImage(IMAGE, 'p', { fetchImpl: html }), /不是图片/)
  const leak = async () => new Response(JSON.stringify({ error: { message: 'bad key secret-key-1234' } }), { status: 400 })
  await assert.rejects(generateImage(IMAGE, 'p', { fetchImpl: leak }), err => !err.message.includes('secret-key') && err.message.includes('***'))
  const denied = async () => new Response('{}', { status: 401 })
  await assert.rejects(generateImage(IMAGE, 'p', { fetchImpl: denied }), /密钥无效/)
})

test('generateImage 遇到 5xx 重试一次', async () => {
  let n = 0
  const flaky = async () => {
    n += 1
    return n === 1 ? new Response('<html>', { status: 502 }) : new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
  }
  assert.equal((await generateImage(IMAGE, 'p', { fetchImpl: flaky })).ext, '.png')
  assert.equal(n, 2)
})

test('Settings 权限 600，密钥不外泄，空密钥不覆盖', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-set-'))
  try {
    const settings = new Settings(dir)
    await settings.update({ image: { baseUrl: 'https://x.example/v1/images/generations/', model: 'm', apiKey: 'sk-abcdefgh1234' }, imageCount: 99 })
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'settings.json'))).mode & 0o777, 0o600)
    const open = publicSettings(await settings.read())
    assert.equal(open.image.baseUrl, 'https://x.example/v1')
    assert.equal(open.image.keyHint, '1234')
    assert.equal(open.imageCount, 4)
    assert.equal(open.imageReady, true)
    assert.ok(!JSON.stringify(open).includes('abcdefgh'))
    await settings.update({ image: { apiKey: '  ', model: 'n' } })
    assert.equal((await settings.read()).image.apiKey, 'sk-abcdefgh1234')
    await assert.rejects(settings.update({ image: { baseUrl: 'javascript:alert(1)' } }), /http/)
    await assert.rejects(settings.update({ image: { extra: '[1]' } }), /JSON/)
    await settings.update({ image: { clearKey: true } })
    assert.equal(publicSettings(await settings.read()).imageReady, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('T02 settings.layout：合并兜底、clamp、缺字段回落、旧文件兼容', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-layout-'))
  try {
    const settings = new Settings(dir)
    // U6：旧 settings.json（无 layout 键，直接写文件模拟）读回自动补 DEFAULTS.layout
    await settings.update({ generateImages: false })
    assert.deepEqual(await settings.read().then(s => s.layout), { chatWidth: 320, heroHeight: 200, articleRatio: 51 })
    // U1：update 合并 layout 且不影响既有键
    await settings.update({ layout: { chatWidth: 400 } })
    const after = await settings.read()
    assert.equal(after.layout.chatWidth, 400)
    assert.equal(after.layout.heroHeight, 200)
    assert.equal(after.generateImages, false)
    // U2：clamp 兜底（下界/非数字/上界/取整）
    await settings.update({ layout: { chatWidth: 100, heroHeight: 'abc', articleRatio: 90 } })
    let layout = (await settings.read()).layout
    assert.equal(layout.chatWidth, 240)
    assert.equal(layout.heroHeight, 200)
    assert.equal(layout.articleRatio, 70)
    await settings.update({ layout: { articleRatio: 52.7 } })
    assert.equal((await settings.read()).layout.articleRatio, 53)
    // U5：边界值原样（宽屏下动态上限由前端管，存储兜底放宽到 4000，合法大值不截断）
    await settings.update({ layout: { chatWidth: 1200 } })
    assert.equal((await settings.read()).layout.chatWidth, 1200)
    await settings.update({ layout: { chatWidth: 240 } })
    assert.equal((await settings.read()).layout.chatWidth, 240)
    // U3：缺字段回落（只存 1 个字段，其余取 DEFAULTS——update 合并语义保证）
    await settings.update({ layout: { heroHeight: 300 } })
    layout = (await settings.read()).layout
    assert.equal(layout.heroHeight, 300)
    assert.equal(layout.chatWidth, 240)
    assert.equal(layout.articleRatio, 53)
    // U4：publicSettings 透传 layout 且不含 apiKey
    await settings.update({ image: { apiKey: 'sk-abcdefgh1234' } })
    const open = publicSettings(await settings.read())
    assert.equal(open.layout.chatWidth, 240)
    assert.ok(!JSON.stringify(open).includes('abcdefgh'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// T11 对话思考等级：settings 补丁按键覆盖 + callModel effort 机制
const EFFORT_MODEL = { reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }

function effortCtx({ effortsModel = EFFORT_MODEL, calls = [] } = {}) {
  return {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }) }
      if (name === 'llm') {
        return {
          prepareCall: async (request, signal, tune) => {
            const controls = tune({}, effortsModel)
            calls.push({ request, controls })
            return {
              config: {},
              async* stream(req) {
                calls.at(-1).streamed = req
                yield { type: 'text-delta', text: 'ok' }
              },
            }
          },
        }
      }
      return undefined
    },
  }
}

test('T11 settings.assistant 补丁按键覆盖：改等级不丢模型、旧形状不抹等级、校验只在动模型字段时生效', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-t11-'))
  try {
    const settings = new Settings(dir)
    await settings.update({ assistant: { provider: ' opencode-go ', model: ' m ', effort: ' high ' } })
    assert.deepEqual((await settings.read()).assistant, { provider: 'opencode-go', model: 'm', effort: 'high' })
    // 只发 effort：provider/model 保留（C3）
    await settings.update({ assistant: { effort: 'off' } })
    assert.deepEqual((await settings.read()).assistant, { provider: 'opencode-go', model: 'm', effort: 'off' })
    // 旧形状只发 provider/model：effort 保留（验收 7 拍板）
    await settings.update({ assistant: { provider: '', model: '' } })
    assert.deepEqual((await settings.read()).assistant, { provider: '', model: '', effort: 'off' })
    // effort 非字符串 → ''（跟随宿主）
    await settings.update({ assistant: { effort: 42 } })
    assert.equal((await settings.read()).assistant.effort, '')
    // 同填同空校验只在补丁动了模型字段时执行；未动则维持现状
    await assert.rejects(settings.update({ assistant: { provider: 'x' } }), /一起填/)
    await assert.rejects(settings.update({ assistant: { model: 'x' } }), /一起填/)
    await settings.update({ assistant: { effort: 'low' } })
    assert.deepEqual((await settings.read()).assistant, { provider: '', model: '', effort: 'low' })
    // effort trim 截 40
    await settings.update({ assistant: { effort: `  ${'x'.repeat(50)}  ` } })
    assert.equal((await settings.read()).assistant.effort, 'x'.repeat(40))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('T11 callModel effort：支持则显式传、不支持回落 light 分支、undefined 与现状一致、off 显式区分', async () => {
  // effort='high' 且模型支持 → 显式 reasoningEffort:'high'
  let calls = []
  let ctx = effortCtx({ calls })
  await callModel(ctx, { system: 's', user: 'u', effort: 'high' })
  assert.equal(calls[0].controls.reasoningEffort, 'high')
  // effort='off' 且模型声明 off 档 → 显式传 'off'（≠ 跟随宿主）
  calls = []
  ctx = effortCtx({ calls })
  await callModel(ctx, { system: 's', user: 'u', effort: 'off' })
  assert.equal(calls[0].controls.reasoningEffort, 'off')
  // effort 不被该模型支持 → 落 light 分支（efforts[0]，脏值防守）
  calls = []
  ctx = effortCtx({ calls, effortsModel: { reasoning: { efforts: [{ id: 'low', name: 'Low' }] } } })
  await callModel(ctx, { system: 's', user: 'u', effort: 'high', light: true })
  assert.equal(calls[0].controls.reasoningEffort, 'low')
  // 非推理模型（无 reasoning）→ 不传 reasoningEffort
  calls = []
  ctx = effortCtx({ calls, effortsModel: {} })
  await callModel(ctx, { system: 's', user: 'u', effort: 'high', light: true })
  assert.equal('reasoningEffort' in calls[0].controls, false)
  // effort=undefined：light → efforts[0]，非 light → 不传（与现状完全一致）
  calls = []
  ctx = effortCtx({ calls })
  await callModel(ctx, { system: 's', user: 'u', light: true })
  assert.equal(calls[0].controls.reasoningEffort, 'off')
  await callModel(ctx, { system: 's', user: 'u' })
  assert.equal('reasoningEffort' in calls[1].controls, false)
})

test('T11 chatTurn 接线：settings.assistant.effort 进入对话调用；produce 正文调用不传 effort', async () => {
  const { mkdtemp: mk, rm: rmdir, mkdir: mkdirp } = await import('node:fs/promises')
  const dir = await mk(join(tmpdir(), 'media-desk-t11-chat-'))
  const beforeHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const calls = []
    let handler = null
    const llmCtx = effortCtx({ calls })
    const ctx = {
      get: name => (name === 'connection' ? { requestRejection: () => undefined } : llmCtx.get(name)),
      effect: fn => fn(),
      webServer: { register: options => { handler = options.handler } },
    }
    plugin.apply(ctx)
    const { Store } = await import('../src/store.js')
    const { Settings } = await import('../src/settings.js')
    const store = new Store(dir)
    await store.read()
    // host 内部的 desk.settings 建在 DSH_HOME/media-desk——测试的 Settings 实例必须落在同一路径才能被 chatTurn 读到
    const settingsRoot = join(dir, 'media-desk')
    await mkdirp(settingsRoot, { recursive: true })
    const settings = new Settings(settingsRoot)
    await settings.update({ assistant: { effort: 'high' } })
    const desk = { settings, producer: { ready: () => false }, monid: null }
    const peer = { principal: { kind: 'owner' } }
    const callChat = body => new Promise((resolve, reject) => {
      const chunks = [Buffer.from(JSON.stringify(body))]
      const res = {
        statusCode: 0, headers: {}, setHeader() {}, headersSent: false,
        end(raw) { try { resolve({ status: this.statusCode, body: JSON.parse(raw) }) } catch (err) { reject(err) } },
      }
      const req = {
        method: 'POST', url: '/media-desk/chat', headers: { 'sec-fetch-site': 'same-origin' },
        async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
      }
      Promise.resolve(handler(req, res, peer)).catch(reject)
    })
    const res = await callChat({ message: '记一下：T11 接线测试' })
    assert.equal(res.status, 200)
    assert.equal(calls.length, 1, '对话走了模型调用')
    assert.equal(calls[0].request.maxTokens !== undefined, true)
    // tune 收到的 effort 通过 reasoningEffort='high' 体现（effortCtx 的模型声明 high）
    assert.equal(calls[0].controls.reasoningEffort, 'high')

    // produce 链路不接 effort：planPrompts/articlePrompts 的 callText 参数不含 effort
    const { Producer } = await import('../src/produce.js')
    const produceCalls = []
    const producer = new Producer({
      store, settings,
      callText: async options => {
        produceCalls.push(options)
        return options.system.includes('策划案')
          ? { text: JSON.stringify({ title: 'T11', cover: 'c', images: [], shots: [{ shot: '特写', visual: 'v', voice: '', seconds: 5, prompt: 'p' }] }), model: 'd' }
          : { text: '# T11\n\n正文', model: 'd' }
      },
      generate: async () => ({ buffer: Buffer.from('89504e47', 'hex'), ext: '.png' }),
      ready: () => false,
    })
    const state = await store.read()
    const [receipt] = applyOps(state, [{ op: 'add_item', title: 'T11 成稿' }]).receipts
    await producer.start(receipt.target, { withImages: false })
    await waitDone(producer, receipt.target)
    assert.equal(produceCalls.length >= 2, true)
    assert.ok(produceCalls.every(options => !('effort' in options)), 'produce 链路不带 effort')
  } finally {
    process.env.DSH_HOME = beforeHome
    if (beforeHome === undefined) delete process.env.DSH_HOME
    await rm(dir, { recursive: true, force: true })
  }
})

test('T11 /models：resolveModelInfo 单模型失败 → efforts:null 不拖垮接口；成功行附 efforts', async () => {
  // 无 llm 服务（0.2.x 语境）：providers 为空，接口不炸
  await hostPluginFixture(async ({ handler }) => {
    const res = await callHost(handler, { method: 'GET', path: 'models', headers: { 'sec-fetch-site': 'same-origin' }, peer: { principal: { kind: 'owner' } } })
    assert.equal(res.status, 200)
    assert.deepEqual(res.body.providers, [])
  })
  // 有 llm：resolveModel 抛错的模型降级 efforts:null，成功模型附 efforts 列表
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-t11-models-'))
  const beforeHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    let handler = null
    const llm = {
      listProviders: async () => [{ id: 'opencode-go', name: 'OpenCode' }],
      listModels: async () => [{ id: 'good', name: 'Good' }, { id: 'bad', name: 'Bad' }],
      resolveModelInfo: async (provider, model) => {
        if (model === 'bad') throw new Error('profile missing')
        return { reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] } }
      },
    }
    const ctx = {
      get: name => (name === 'llm' ? llm : name === 'connection' ? { requestRejection: () => undefined } : undefined),
      effect: fn => fn(),
      webServer: { register: options => { handler = options.handler } },
    }
    plugin.apply(ctx)
    const res = await callHost(handler, { method: 'GET', path: 'models', headers: { 'sec-fetch-site': 'same-origin' }, peer: { principal: { kind: 'owner' } } })
    assert.equal(res.status, 200)
    assert.equal(res.body.providers.length, 1)
    assert.deepEqual(res.body.providers[0].models, [
      { id: 'good', name: 'Good', efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] },
      { id: 'bad', name: 'Bad', efforts: null },
    ])
  } finally {
    if (beforeHome === undefined) delete process.env.DSH_HOME
    await rm(dir, { recursive: true, force: true })
  }
})

test('T11 旧 settings.json 无 effort 键：读回自动补 effort=空字符串', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-t11-old-'))
  try {
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ assistant: { provider: 'p', model: 'm' }, imageCount: 2 }), { mode: 0o600 })
    const settings = new Settings(dir)
    assert.deepEqual((await settings.read()).assistant, { provider: 'p', model: 'm', effort: '' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('normalizePlan 丢弃多余字段并按设置截断', () => {
  const plan = normalizePlan({ title: 'T', cover: 'c', images: [{ prompt: 'a', evil: 1 }, { prompt: 'b' }, { prompt: 'c' }], shots: [{ prompt: 'x', seconds: 999 }, 'bad', null] }, { imageCount: 2, shotCount: 6 }, 'fallback')
  assert.equal(plan.images.length, 2)
  assert.equal(plan.images[0].evil, undefined)
  assert.equal(plan.shots.length, 1)
  assert.equal(plan.shots[0].seconds, 60)
  assert.equal(normalizePlan(null, { imageCount: 1, shotCount: 1 }, 'F').title, 'F')
  // T10：mode 透传给 articlePrompts（single/collection 之外丢弃）
  assert.equal(normalizePlan({ mode: 'collection' }, { imageCount: 1, shotCount: 1 }, 'F').mode, 'collection')
  assert.equal(normalizePlan({ mode: 'single' }, { imageCount: 1, shotCount: 1 }, 'F').mode, 'single')
  assert.equal(normalizePlan({ mode: 'nonsense' }, { imageCount: 1, shotCount: 1 }, 'F').mode, undefined)
  // T10：drinkCount 透传（约束合集编号段与排名数量）
  assert.equal(normalizePlan({ drinkCount: 3 }, { imageCount: 1, shotCount: 1 }, 'F').drinkCount, 3)
  assert.equal(normalizePlan({ drinkCount: 99 }, { imageCount: 1, shotCount: 1 }, 'F').drinkCount, 24)
  assert.equal(normalizePlan({ drinkCount: 'x' }, { imageCount: 1, shotCount: 1 }, 'F').drinkCount, undefined)
})

async function producerFixture({ callText, generate, ready = true }) {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-prod-'))
  const store = new Store(dir)
  await store.read()
  const settings = new Settings(dir)
  await settings.update({ imageCount: 1, shotCount: 2, voice: '短句，爱用比喻', ...(ready ? { image: { baseUrl: 'https://i.example/v1', model: 'm', apiKey: 'k' } } : {}) })
  return { dir, store, settings, producer: new Producer({ store, settings, callText, generate }) }
}

async function waitDone(producer, id) {
  for (let i = 0; i < 200 && producer.isRunning(id); i += 1) await new Promise(r => setTimeout(r, 5))
}

const isPlan = system => system.includes('策划案')
const PLAN = JSON.stringify({ title: '最终标题', cover: 'cover', characters: 'a man', images: [{ anchor: '第一节', caption: '图注', prompt: 'fig' }], shots: [{ shot: '特写', visual: '手', voice: '说', seconds: 4, prompt: 's1' }, { shot: '全景', visual: '街', voice: '说', seconds: 6, prompt: 's2' }] })

test('Producer 跑完整条线：文章、规划、全部图片，语气进入提示词', async () => {
  const prompts = []
  const systems = []
  const callText = async ({ system, onText }) => {
    systems.push(system)
    if (isPlan(system)) return { text: PLAN, model: 'deepseek' }
    onText('# 模型标题\n\n正文')
    return { text: '# 模型标题\n\n## 第一节\n正文', model: 'deepseek' }
  }
  const generate = async (_, prompt) => {
    prompts.push(prompt)
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    assert.equal(await producer.start('seed_2'), true)
    assert.equal(await producer.start('seed_2'), false)
    await waitDone(producer, 'seed_2')
    const item = (await store.read()).items.find(i => i.id === 'seed_2')
    const p = item.production
    assert.equal(p.status, 'done')
    assert.equal(p.title, '最终标题')
    assert.match(p.article, /## 第一节/)
    assert.doesNotMatch(p.article, /模型标题/)
    assert.equal(p.cover.status, 'done')
    assert.match(p.cover.src, /^media-desk\/files\/g_.+\.png$/)
    assert.equal(p.shots.length, 2)
    assert.ok(p.shots.every(s => s.status === 'done'))
    assert.equal(item.status, 'draft')
    assert.equal(prompts.length, 4)
    assert.ok(prompts.some(x => x.includes('black and white') && x.includes('a man')))
    assert.ok(systems.every(x => x.includes('短句，爱用比喻')))
    assert.ok(isPlan(systems[0]))
    assert.equal((await stat(join(dir, 'files', p.cover.src.split('/').pop()))).size, PNG.length)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Producer 关闭生图时只写文字，资产全部 skipped，之后可以单张补画', async () => {
  let generated = 0
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'd' } : { text: '# T\n\n正文', model: 'd' })
  const generate = async () => {
    generated += 1
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    await producer.start('seed_2', { withImages: false })
    await waitDone(producer, 'seed_2')
    let p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.withImages, false)
    assert.equal(p.status, 'done')
    assert.match(p.article, /正文/)
    assert.equal(p.cover.status, 'skipped')
    assert.equal(p.images.length, 1)
    assert.equal(p.images[0].status, 'skipped')
    assert.equal(p.shots.length, 2)
    assert.ok(p.shots.every(s => s.status === 'skipped' && s.voice && s.prompt))
    assert.equal(p.needsProvider, undefined)
    assert.equal(generated, 0)

    // 之后想补画某一张，仍然可以单独发起
    await producer.regenerate('seed_2', 'cover')
    for (let i = 0; i < 200 && producer.anyAssetActive('seed_2'); i++) await new Promise(r => setTimeout(r, 5))
    assert.equal(producer.anyAssetActive('seed_2'), false)
    p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.cover.status, 'done')
    assert.equal(generated, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('设置里的默认生图开关生效，单次选择可以覆盖', async () => {
  let generated = 0
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'd' } : { text: '# T\n正文', model: 'd' })
  const generate = async () => {
    generated += 1
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, settings, producer } = await producerFixture({ callText, generate })
  try {
    assert.equal((await settings.read()).generateImages, true)
    await settings.update({ generateImages: false })
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    let p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.withImages, false)
    assert.equal(generated, 0)

    await producer.start('seed_3', { withImages: true })
    await waitDone(producer, 'seed_3')
    p = (await store.read()).items.find(i => i.id === 'seed_3').production
    assert.equal(p.withImages, true)
    assert.ok(generated > 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Producer 模型漏掉分镜时用模板补齐', async () => {
  const callText = async ({ system }) => (isPlan(system) ? { text: '{"title":"T","cover":"c","images":[],"shots":[{"shot":"特写","visual":"手","prompt":"x"}]}', model: 'd' } : { text: '# T\n## 甲\n正文', model: 'd' })
  const { dir, store, producer } = await producerFixture({ callText, generate: async () => ({ buffer: PNG, ext: '.png' }) })
  try {
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    const p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.images.length, 1)
    assert.equal(p.shots.length, 2)
    assert.deepEqual(p.shots.map(s => s.no), [1, 2])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Producer 文章和图片同时开工，策划案流式露出标题和分镜', async () => {
  const order = []
  let release
  const gate = new Promise((r) => { release = r })
  const callText = async ({ system, onText }) => {
    if (isPlan(system)) {
      onText('{"title":"流式标题","shots":[{"visual":"第一镜"},{"visual":"第二镜"}]')
      return { text: PLAN, model: 'd' }
    }
    order.push('article-start')
    await gate
    order.push('article-end')
    return { text: '正文', model: 'd' }
  }
  const generate = async () => {
    order.push('image')
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    await producer.start('seed_2')
    for (let i = 0; i < 100 && !order.includes('image'); i += 1) await new Promise(r => setTimeout(r, 5))
    // 文章还没写完，图片已经开始了
    assert.ok(order.includes('image'))
    assert.ok(!order.includes('article-end'))
    const live = producer.status('seed_2')
    assert.equal(live.title, '流式标题')
    assert.deepEqual(live.visuals, ['第一镜', '第二镜'])
    release()
    await waitDone(producer, 'seed_2')
    const p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.status, 'done')
    assert.equal(p.article, '正文')
    assert.equal(p.title, '最终标题')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Producer 一张图失败不影响其他，可以单独重画', async () => {
  let fail = true
  const generate = async (_, prompt) => {
    if (prompt.includes('s1') && fail) throw new Error('额度不足')
    return { buffer: PNG, ext: '.png' }
  }
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'd' } : { text: '# T\n正文', model: 'd' })
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    let p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.status, 'done')
    assert.equal(p.shots[0].status, 'failed')
    assert.equal(p.shots[0].error, '额度不足')
    assert.equal(p.shots[1].status, 'done')
    fail = false
    await producer.regenerate('seed_2', 'shot:0')
    // Windows 实测：固定 40ms 可能早于异步写盘完成，rmdir 会 ENOTEMPTY——轮询到状态 done 为止
    for (let i = 0; i < 200; i += 1) {
      p = (await store.read()).items.find(i => i.id === 'seed_2').production
      if (p.shots[0].status === 'done') break
      await new Promise(r => setTimeout(r, 10))
    }
    p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.shots[0].status, 'done')
    await assert.rejects(producer.regenerate('seed_2', '../x'), /目标无效/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Producer 没接生图时只出文字和分镜文案，没有模型时给结构草稿', async () => {
  const callText = async () => { throw new Error('no model') }
  const generate = async () => { throw new Error('不该被调用') }
  const { dir, store, producer } = await producerFixture({ callText, generate, ready: false })
  try {
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    const p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.status, 'done')
    assert.equal(p.engine, 'local')
    assert.match(p.article, /结构草稿/)
    assert.equal(p.needsProvider, true)
    assert.equal(p.cover.status, 'skipped')
    assert.equal(p.shots.length, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Producer 可以取消，重启后卡住的任务会被标记为中断', async () => {
  const callText = ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
  const { dir, store, producer } = await producerFixture({ callText, generate: async () => ({ buffer: PNG, ext: '.png' }) })
  try {
    await producer.start('seed_2')
    await producer.cancel('seed_2')
    await waitDone(producer, 'seed_2')
    assert.equal((await store.read()).items.find(i => i.id === 'seed_2').production.status, 'cancelled')

    await store.mutate('x', (s) => { s.items.find(i => i.id === 'seed_3').production = { status: 'running', cover: { status: 'running' }, images: [], shots: [] }; return s }, { undoable: false })
    await producer.settle('seed_3')
    const p = (await store.read()).items.find(i => i.id === 'seed_3').production
    assert.equal(p.status, 'failed')
    assert.equal(p.cover.status, 'idle')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

function revisable() {
  return {
    status: 'done', title: '旧标题', article: '开头一段。\n\n## 第一节\n\n这里要改。',
    cover: { prompt: 'c', status: 'done' }, images: [{ caption: '图', prompt: 'i', status: 'done', anchor: '第一节' }],
    shots: [{ no: 1, shot: '中景', visual: 'v', voice: 'x', seconds: 5, prompt: 'p', status: 'done' }],
  }
}

test('applyRevision 改标题、局部替换、只重画改了画面的图', () => {
  const p = revisable()
  const { receipts, errors, targets } = applyRevision(p, {
    title: '新标题', edits: [{ find: '这里要改', replace: '$& 改好了' }, { find: '不存在的句子', replace: 'x' }],
    cover: { prompt: 'night' }, images: [{ no: 1, caption: '新图注' }], shots: [{ no: 1, voice: '新口播', prompt: 'top' }, { no: 9, prompt: '越界' }],
  })
  assert.equal(p.title, '新标题')
  // replace 里的 $& 不能被当成替换语法
  assert.match(p.article, /\$& 改好了/)
  assert.equal(p.images[0].caption, '新图注')
  assert.equal(p.images[0].prompt, 'i')
  assert.equal(p.shots[0].voice, '新口播')
  assert.deepEqual(targets, ['cover', 'shot:0'])
  assert.equal(errors.length, 1)
  assert.ok(receipts.length >= 4)
})

test('applyRevision 忽略垃圾输入，整篇重写时去掉一级标题', () => {
  const p = revisable()
  const before = JSON.stringify(p)
  assert.deepEqual(applyRevision(p, null), { receipts: [], errors: [], targets: [] })
  applyRevision(p, { images: 'x', shots: [null, 3], edits: [1, { find: 2 }], title: 5 })
  assert.equal(JSON.stringify(p), before)
  applyRevision(p, { article: '# 标题\n\n新的正文' })
  assert.equal(p.article, '新的正文')
})

test('chatPrompts 只有成稿完成时才把成稿交给模型', () => {
  const state = seed()
  const item = state.items[0]
  assert.doesNotMatch(chatPrompts(state, 'x', { focusId: item.id }).user, /<production>/)
  item.production = { ...revisable(), article: '独特正文' }
  const prompts = chatPrompts(state, 'x', { focusId: item.id })
  assert.match(prompts.user, /<production>.*独特正文/)
  assert.match(prompts.system, /revise/)
  item.production.status = 'running'
  assert.doesNotMatch(chatPrompts(state, 'x', { focusId: item.id }).user, /<production>/)
})

test('chatPrompts 把读到的网页正文交给模型，并说明链接已读', () => {
  const state = seed()
  const plain = chatPrompts(state, '你好', {})
  assert.doesNotMatch(plain.user, /<pages>/)
  assert.doesNotMatch(plain.system, /没有联网/)
  const pages = [{ url: 'https://example.com/a', title: '一篇文章', text: '这段是正文。' }]
  const prompts = chatPrompts(state, '看看这个 https://example.com/a', { pages })
  assert.match(prompts.user, /<pages>.*这段是正文/)
  assert.match(prompts.system, /不要说「读不到」/)
  const failed = chatPrompts(state, '看看这个', { pages: [{ url: 'https://example.com/b', title: null, text: '', error: '页面返回 403' }] })
  assert.match(failed.user, /页面返回 403/)
})

test('saveProduction 写出文章、脚本和素材，标题里的路径字符被清掉', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-save-'))
  try {
    const filesDir = join(dir, 'files')
    await mkdir(filesDir)
    await writeFile(join(filesDir, 'a.jpg'), PNG)
    await writeFile(join(filesDir, 'b.jpg'), PNG)
    const p = revisable()
    p.title = '../危险/标题: 测试'
    p.cover.src = 'media-desk/files/a.jpg'
    p.images[0].src = 'media-desk/files/b.jpg'
    p.shots[0].src = 'media-desk/assets/../../secret.jpg'
    p.shots[0].voice = '带|竖线'
    const saved = await saveProduction(p, { filesDir, exportDir: join(dir, 'out'), videoCover: Buffer.from([0xff, 0xd8, 0xff]) })
    assert.ok(saved.path.startsWith(join(dir, 'out', '危险 标题 测试--unversioned--')))
    const names = await readdir(saved.path)
    assert.deepEqual(names.sort(), ['manifest.json', '分镜脚本.md', '封面原图.jpg', '视频封面.jpg', '脚本.md', '配图1.jpg'].sort())
    const article = await readFile(join(saved.path, '脚本.md'), 'utf8')
    assert.match(article, /^# \.\.\/危险/)
        assert.match(article, /这里要改。\n\n!\[图\]\(配图1\.jpg\)/)
    assert.match(await readFile(join(saved.path, '分镜脚本.md'), 'utf8'), /带｜竖线/)
    // 每次保存都创建新目录，保留旧目录中的用户修改。
    p.savedPath = saved.path
    await writeFile(join(saved.path, '脚本.md'), 'USER EDIT')
    assert.notEqual((await saveProduction({ ...p, title: '改名了' }, { filesDir, exportDir: join(dir, 'out') })).path, saved.path)
    assert.equal(await readFile(join(saved.path, '脚本.md'), 'utf8'), 'USER EDIT')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolveExportDir 展开 ~，空值用默认位置', () => {
  assert.match(resolveExportDir(''), /Documents[\\/]自媒体工作台$/)
  assert.ok(!resolveExportDir('~/x').startsWith('~'))
  assert.equal(resolveExportDir('/tmp/x'), '/tmp/x')
})

test('风格：只留白名单字段，能变成写作要求，并进入提示词', () => {
  const style = normalizeStyle({ name: '慢半拍', summary: 's', tone: 't', words: ['那天', 3, ''], samples: ['样句'], evil: 1 })
  assert.equal(style.evil, undefined)
  assert.deepEqual(style.words, ['那天'])
  assert.match(styleToVoice(style), /常用词：那天/)
  assert.equal(normalizeStyle(null, '备用').name, '备用')
  assert.equal(styleToVoice(null), '')
  assert.match(stylePrompts('素材', '').system, /文风分析师/)

  const state = seed()
  const item = state.items[0]
  const { receipts } = applyOps(state, [{ op: 'add_style', name: '我的', tone: '很独特的语气' }])
  assert.equal(activeStyle(state), null)
  // 没选风格时用设置里的语气
  assert.match(articlePrompts(state, item, '旧语气').system, /旧语气/)
  applyOps(state, [{ op: 'set_style', id: receipts[0].target }])
  const prompts = articlePrompts(state, item, '旧语气')
  assert.match(prompts.system, /很独特的语气/)
  assert.doesNotMatch(prompts.system, /旧语气/)
  assert.match(planPrompts(state, item, { imageCount: 1, shotCount: 1 }).system, /很独特的语气/)
  applyOps(state, [{ op: 'delete_style', id: receipts[0].target }])
  assert.equal(state.activeStyleId, null)
})

test('脚本提示词带上策划好的事实和口播，保证数字一致', () => {
  const state = seed()
  const plan = { title: 'T', outline: ['甲'], facts: ['存了 214 条提示词'], shots: [{ visual: 'v', voice: '三个月存了 214 条' }] }
  const { system, user } = articlePrompts(state, state.items[0], '', plan)
  assert.match(system, /口播脚本/)
  assert.match(system, /存了 214 条提示词/)
  assert.match(user, /三个月存了 214 条/)
  const normalized = normalizePlan({ title: 'T', coverText: '封面字', facts: ['a', 1] }, { imageCount: 0, shotCount: 0 }, 'x')
  assert.equal(normalized.coverText, '封面字')
  assert.deepEqual(normalized.facts, ['a'])
  assert.equal(normalizePlan({}, { imageCount: 0, shotCount: 0 }, '很长很长很长很长很长的标题').coverText.length, 12)
})

test('风格预设：旧模板换成新预设，清空示例也不会删预设', async () => {
  const { STYLE_CATEGORIES, STYLE_PRESETS } = await import('../src/style-presets.js')
  for (const row of STYLE_PRESETS) {
    assert.ok(STYLE_CATEGORIES.includes(row.category), row.name)
    for (const key of ['icon', 'name', 'summary', 'tone', 'sentences', 'opening', 'structure']) assert.ok(row[key], `${row.name} 缺 ${key}`)
    assert.ok(row.words.length && row.avoid.length && row.samples.length, row.name)
    assert.ok(!/[\u4e00-\u9fff]/.test(row.icon), `${row.name} 的图标不能是汉字`)
  }
  assert.equal(new Set(STYLE_PRESETS.map(row => row.icon)).size, STYLE_PRESETS.length)
  for (const category of STYLE_CATEGORIES) assert.ok(STYLE_PRESETS.some(row => row.category === category), category)

  const old = { items: [], activeStyleId: 'seed_style_story', styles: [{ id: 'seed_style_story', name: '松弛讲故事', sample: true }, { id: 'st_1', name: '我的' }] }
  migrateState(old)
  assert.equal(old.activeStyleId, 'preset_story')
  assert.equal(old.styles.some(row => row.id.startsWith('seed_style_')), false)
  assert.equal(old.styles[0].name, '我的')
  assert.equal(old.styles.filter(row => row.preset).length, STYLE_PRESETS.length)

  // 预设删过之后不再补回来
  const deleted = migrateState({ items: [], sampleCleared: true })
  assert.equal(deleted.styles.length, STYLE_PRESETS.length)
  applyOps(deleted, [{ op: 'delete_style', id: 'preset_news' }])
  assert.equal(migrateState(deleted).styles.some(row => row.id === 'preset_news'), false)

  const state = seed()
  assert.equal(state.styles.length, STYLE_PRESETS.length)
  assert.ok(state.items.some(row => row.sample))
  applyOps(state, [{ op: 'add_style', name: '我的' }, { op: 'set_style', id: 'preset_travel' }, { op: 'clear_samples' }])
  assert.equal(state.items.some(row => row.sample), false)
  assert.equal(state.metrics.some(row => row.sample), false)
  assert.equal(state.skills.some(row => row.sample), false)
  assert.equal(state.accounts.some(row => row.sample), false)
  assert.equal(state.styles.length, STYLE_PRESETS.length + 1)
  assert.equal(state.activeStyleId, 'preset_travel')
})

test('harvestText 抽出正文，去掉脚本和导航', async () => {
  const page = '<html><head><title>标题</title><style>x{}</style></head><body><nav>导航内容不要这段内容</nav><script>var a=1</script><p>这是第一段正文内容，足够长。</p><div>这是第二段&amp;正文内容，足够长。</div></body></html>'
  const { text, title } = await harvestText('https://93.184.216.34/a', async () => new Response(page, { headers: { 'content-type': 'text/html' } }))
  assert.equal(title, '标题')
  assert.match(text, /第一段正文/)
  assert.match(text, /第二段&正文/)
  assert.doesNotMatch(text, /导航|var a/)
  await assert.rejects(harvestText('http://127.0.0.1/x'), /本机|内网/)
})

test('harvestText 优先取主内容容器，丢掉页面其余部分', async () => {
  const body = '正文第一句，讲的是穿戴式香水这件小事。'.repeat(14)
  const page = `<html><head><title>文章</title></head><body>
    <div class="sidebar">侧边栏里的推荐位，不该进正文。</div>
    <div class="rich_media_content" id="js_content"><p>${body}</p><p>结尾一句。</p></div>
    <div class="footer">页脚里的版权和关注引导，不该进正文。</div>
  </body></html>`
  const { text } = await harvestText('https://93.184.216.34/a', async () => new Response(page, { headers: { 'content-type': 'text/html' } }))
  assert.match(text, /正文第一句/)
  assert.match(text, /结尾一句/)
  assert.doesNotMatch(text, /侧边栏|页脚/)
})

test('harvestText 页面被截断、脚本没有结尾标签时也不漏出代码', async () => {
  const body = '这是一段正文内容，讲得足够长，能留下来。'.repeat(5)
  // 模拟截断：<script> 开了没有 </script>，真实平台的大页面就是这样
  const page = `<html><body><div id="js_content"><p>${body}</p></div><script type="text/javascript">if (!window.console) window.console = { log: function() {} }; var el = document.getElementById('x');`
  const { text } = await harvestText('https://93.184.216.34/a', async () => new Response(page, { headers: { 'content-type': 'text/html' } }))
  assert.match(text, /这是一段正文内容/)
  assert.doesNotMatch(text, /window\.console|getElementById|function/)
})

test('applyRevision 能改封面大字', () => {
  const p = revisable()
  const { receipts } = applyRevision(p, { coverText: '新大字' })
  assert.equal(p.coverText, '新大字')
  assert.match(receipts[0], /新大字/)
})

test('提炼风格时，用户起的名字优先于模型起的名字', async () => {
  const { normalizeStyle } = await import('../src/style.js')
  assert.equal(normalizeStyle({ name: '慢半拍' }, '我自己').name, '我自己')
  assert.equal(normalizeStyle({ name: '慢半拍' }, '').name, '慢半拍')
  assert.equal(normalizeStyle({}, '').name, '未命名风格')
})

test('Monid：主页链接只认三个平台和固定格式的 ID', async () => {
  const { findUrl, parseAccountUrl } = await import('../src/monid.js')
  assert.equal(parseAccountUrl('https://www.xiaohongshu.com/user/profile/aaaabbbbccccdddd00001111?xsec=1').platform, '小红书')
  assert.equal(parseAccountUrl('https://www.douyin.com/user/MS4wLjABAAAAabcdefghijklmnopqrstuvwxyz?from=1').id, 'MS4wLjABAAAAabcdefghijklmnopqrstuvwxyz')
  assert.equal(parseAccountUrl('https://space.bilibili.com/12345678/video').id, '12345678')
  for (const bad of ['https://evil.example/user/profile/aaaabbbbccccdddd00001111', 'https://xiaohongshu.com.evil.example/user/profile/aaaabbbbccccdddd00001111', 'https://www.xiaohongshu.com/user/profile/--query', 'https://www.douyin.com/user/self', 'javascript:alert(1)']) {
    assert.equal(parseAccountUrl(bad), null, bad)
  }
  assert.equal(findUrl('长按复制 https://v.douyin.com/abc/ 打开抖音'), 'https://v.douyin.com/abc/')
})

test('Monid：短链只跟平台自己的域名，打开后不是主页就报错', async () => {
  const { resolveAccount } = await import('../src/monid.js')
  await assert.rejects(resolveAccount('https://evil.example/x', async () => assert.fail('不该请求')), /认不出/)
  await assert.rejects(resolveAccount('没有链接'), /没找到链接/)
  const hops = []
  const fake = async (url) => { hops.push(url); return { headers: new Headers({ location: 'https://space.bilibili.com/42' }) } }
  const account = await resolveAccount('看这个 https://b23.tv/abc', fake)
  assert.equal(account.id, '42')
  assert.equal(hops.length, 1)
})

test('Monid：从 .cmd shim 找到真正的 CLI 入口（含转发壳）', async () => {
  const { resolveMonidEntry } = await import('../src/monid.js')
  const dir = await mkdtemp(join(tmpdir(), 'monid-shim-'))
  try {
    const entry = join(dir, 'node_modules', '@monid-ai', 'cli', 'dist', 'index.js')
    await mkdir(join(dir, 'node_modules', '@monid-ai', 'cli', 'dist'), { recursive: true })
    await writeFile(entry, '')
    const shim = join(dir, 'monid.cmd')
    await writeFile(shim, '@ECHO off\r\n"%dp0%\\node_modules\\@monid-ai\\cli\\dist\\index.js" %*')
    assert.equal(await resolveMonidEntry(shim), entry)
    const forwarder = join(dir, 'forwarder.cmd')
    await writeFile(forwarder, '@echo off\r\ncall "' + shim + '" %*')
    assert.equal(await resolveMonidEntry(forwarder), entry)
    assert.equal(await resolveMonidEntry(join(dir, 'no-such-dir', 'missing.cmd')), null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Monid：有 JS 入口时用 node 执行，参数原样传、不经过 shell', async () => {
  const { createMonidRunner } = await import('../src/monid.js')
  const calls = []
  const exec = (file, argv, options, callback) => { calls.push({ file, argv, options }); callback(null, '{"balance":{"value":0,"currency":"USD"}}', '') }
  const run = createMonidRunner(exec, async () => ({ bin: 'C:\\npm\\monid.cmd', entry: 'C:\\npm\\node_modules\\@monid-ai\\cli\\dist\\index.js', path: 'C:\\npm' }))
  assert.deepEqual(await run(['--query', '{"limit":1}', '-j']), { balance: { value: 0, currency: 'USD' } })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].file, process.execPath)
  assert.deepEqual(calls[0].argv, ['C:\\npm\\node_modules\\@monid-ai\\cli\\dist\\index.js', '--query', '{"limit":1}', '-j'])
  assert.equal(calls[0].options.env.NO_COLOR, '1')
  assert.equal(calls[0].options.env.PATH, 'C:\\npm')
})

test('Monid：没有 JS 入口时照旧直接调用命令本身', async () => {
  const { createMonidRunner } = await import('../src/monid.js')
  const calls = []
  const exec = (file, argv, options, callback) => { calls.push({ file, argv }); callback(null, '{"ok":true}', '') }
  const run = createMonidRunner(exec, async () => ({ bin: '/usr/local/bin/monid', entry: null, path: '/usr/local/bin' }))
  assert.deepEqual(await run(['balance', '-j']), { ok: true })
  assert.equal(calls[0].file, '/usr/local/bin/monid')
  assert.deepEqual(calls[0].argv, ['balance', '-j'])
})

const xhsOutput = { code: 0, success: true, data: { notes: [
  { id: 'a'.repeat(24), title: '第一条', desc: '正文', create_time: 1790000000, likes: 10, comments_count: 2, collected_count: 3, share_count: 1, view_count: 0, images_list: [{ url: 'http://ci.example/1.jpg' }] },
  { id: 'not-valid', title: '坏数据' },
] } }

test('Monid：只取用得到的字段，坏数据和平台报错都不进来', async () => {
  const { normalizePosts, normalizeProfile } = await import('../src/monid.js')
  const [note, ...rest] = normalizePosts('小红书', xhsOutput)
  assert.equal(rest.length, 0)
  assert.deepEqual([note.title, note.likes, note.views, note.cover], ['第一条', 10, 0, 'https://ci.example/1.jpg'])
  assert.equal(note.url, `https://www.xiaohongshu.com/explore/${'a'.repeat(24)}`)
  const [video] = normalizePosts('抖音', { status_code: 0, aweme_list: [{ aweme_id: '123', desc: '第一行\n第二行', create_time: 1790000000, statistics: { digg_count: 5, play_count: 0 }, video: { cover: { url_list: ['https://p.example/c.jpg'] } } }] })
  assert.deepEqual([video.title, video.likes, video.url], ['第一行', 5, 'https://www.douyin.com/video/123'])
  const [bili] = normalizePosts('B站', { code: 0, data: { list: { vlist: [{ bvid: 'BV1xx', title: '视频', created: 1790000000, play: 99, comment: 1, pic: '//i0.example/a.jpg' }] } } })
  assert.deepEqual([bili.views, bili.cover], [99, 'https://i0.example/a.jpg'])
  assert.throws(() => normalizePosts('抖音', { status_code: 8, status_msg: '账号不存在' }), /账号不存在/)
  assert.throws(() => normalizePosts('B站', { code: -404, message: '啥都木有' }), /啥都木有/)
  assert.equal(normalizeProfile('B站', { profile: { data: { name: '某人' } }, relation: { follower: 7 } }).followers, 7)
  assert.equal(normalizeProfile('小红书', { profile: { data: { nickname: '某人', interactions: [{ type: 'fans', count: 8 }] } } }).followers, 8)
})

test('Monid：花费累加，资料失败不影响内容，预算拦截和没装都说清楚', async () => {
  const { fetchAccount, monidStatus } = await import('../src/monid.js')
  const account = { platform: '小红书', id: 'a'.repeat(24), url: 'u' }
  const calls = []
  const run = async (args) => {
    calls.push(args)
    if (args.includes('/api/v1/xiaohongshu/app_v2/get_user_info')) throw new Error('超时')
    return { status: 'COMPLETED', cost: { value: 0.01 }, output: xhsOutput }
  }
  const result = await fetchAccount(account, run)
  assert.equal(result.posts.length, 1)
  assert.equal(result.cost, 0.01)
  assert.equal(calls.length, 2)
  assert.deepEqual(JSON.parse(calls[0][calls[0].indexOf('--query') + 1]), { user_id: 'a'.repeat(24) })
  await assert.rejects(fetchAccount(account, async () => ({ status: 'BLOCKED' })), /预算限制/)
  await assert.rejects(fetchAccount(account, async () => null), /还没装好/)
  await assert.rejects(fetchAccount(account, async () => ({ status: 'COMPLETED', output: { code: 0, data: { notes: [] } } })), /没抓到内容/)
  assert.deepEqual(await monidStatus(async () => null), { state: 'missing' })
  assert.deepEqual(await monidStatus(async () => ({ error: { code: 'AUTH_FAILED' } })), { state: 'nokey' })
  assert.deepEqual(await monidStatus(async () => ({ balance: { value: 1.5, currency: 'USD' } })), { state: 'ready', balance: { value: 1.5, currency: 'USD' } })
})

test('Monid：重复导入保留累计快照，示例数据退出统计，没有播放量时按互动排序', async () => {
  const { importPosts, normalizePosts, postsToMaterial } = await import('../src/monid.js')
  const { computeInsights } = await import('../src/learn.js')
  const posts = normalizePosts('小红书', xhsOutput)
  const draft = { items: [{ id: 's', title: '示例', status: 'published', sample: true }], metrics: [{ id: 'sm', itemId: 's', platform: '抖音', date: '2026-01-01T00:00:00Z', views: 9999, likes: 1, sample: true }], accounts: [{ id: 'sa', followers: 500, sample: true }] }
  const account = { platform: '小红书', id: 'x', url: 'https://www.xiaohongshu.com/user/profile/x' }
  const first = importPosts(draft, { account, profile: { nickname: '我', followers: 100 }, posts, now: '2026-01-01T08:00:00Z' })
  assert.deepEqual(first, { added: 1, updated: 0 })
  const item = draft.items.find(row => row.imported)
  item.title = '我改过的标题'
  const second = importPosts(draft, { account, profile: { nickname: '我', followers: 120 }, posts: [{ ...posts[0], likes: 50 }], now: '2026-01-01T09:00:00Z' })
  assert.deepEqual(second, { added: 0, updated: 1 })
  assert.equal(draft.items.filter(row => row.imported).length, 1)
  assert.equal(item.title, '我改过的标题')
  assert.equal(draft.metrics.filter(row => row.externalId).length, 2)
  assert.equal(draft.accounts.filter(row => row.externalId).length, 1)
  const insights = computeInsights(draft)
  assert.equal(insights.hasSample, false)
  assert.equal(insights.views, 0)
  assert.equal(insights.engaged, 56)
  assert.equal(insights.published, 1)
  assert.equal(insights.followers, 120)
  assert.equal(insights.top[0].engaged, 56)
  assert.match(postsToMaterial(posts), /第一条\n正文/)
})

test('Monid：不经过 shell，混着提示也能解析，出错时读得到错误', async () => {
  const { createMonidRunner } = await import('../src/monid.js')
  const located = async () => ({ bin: '/x/monid', path: '/x' })
  let seen
  const noisy = createMonidRunner((bin, args, options, callback) => {
    seen = { bin, args, options }
    callback(null, '有新版本可用\n{"balance":{"value":1}}\n', '')
  }, located)
  const injected = '$(touch /tmp/pwned); --query'
  assert.deepEqual(await noisy(['run', injected]), { balance: { value: 1 } })
  assert.equal(seen.bin, '/x/monid')
  assert.deepEqual(seen.args, ['run', injected])
  assert.equal(seen.options.shell, undefined)
  assert.equal(seen.options.env.NO_COLOR, '1')
  const failing = createMonidRunner((bin, args, options, callback) => callback(new Error('exit 1'), '{"error":{"code":"AUTH_FAILED"}}', ''), located)
  assert.equal((await failing(['balance', '-j'])).error.code, 'AUTH_FAILED')
  const broken = createMonidRunner((bin, args, options, callback) => callback(new Error('exit 1'), '', '坏了'), located)
  await assert.rejects(broken(['balance', '-j']), /坏了/)
  assert.equal(await createMonidRunner(() => assert.fail('不该运行'), async () => null)(['balance', '-j']), null)
})

test('Monid：封面存到本地，内网地址、非图片和已有封面都跳过', async () => {
  const { mkdtemp, readdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { saveCovers } = await import('../src/monid.js')
  const dir = await mkdtemp(join(tmpdir(), 'md-covers-'))
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])
  const requested = []
  const fake = async (url) => {
    requested.push(String(url))
    if (String(url).includes('html')) return new Response('<html>', { status: 200 })
    return new Response(png, { status: 200 })
  }
  const posts = [
    { id: 'ok', cover: 'https://93.184.216.34/a.png' },
    { id: 'html', cover: 'https://93.184.216.34/html' },
    { id: 'private', cover: 'https://127.0.0.1/secret.png' },
    { id: 'none', cover: null },
    { id: 'known', cover: 'https://93.184.216.34/known.png' },
  ]
  const state = { items: [{ externalId: '抖音:known', media: { src: 'media-desk/files/x.png' } }] }
  const saved = await saveCovers(posts, '抖音', state, dir, fake)
  assert.deepEqual([...saved.keys()], ['ok'])
  assert.match(saved.get('ok'), /^media-desk\/files\/c_[\w]+\.png$/)
  assert.equal(requested.some(url => url.includes('127.0.0.1') || url.includes('known')), false)
  assert.equal((await readdir(dir)).length, 1)
  await rm(dir, { recursive: true })
})

test('排期：排上日历就是待发布，取消排期退回草稿，已发布不动', () => {
  const state = seed()
  const [ideaR, doneR] = applyOps(state, [{ op: 'add_item', title: '只有灵感' }, { op: 'add_item', title: '已成稿' }]).receipts
  const done = state.items.find(row => row.id === doneR.target)
  done.production = { status: 'done', title: '已成稿' }
  applyOps(state, [{ op: 'schedule_item', id: ideaR.target, scheduledAt: '2026-12-01T12:00:00Z' }, { op: 'schedule_item', id: doneR.target, scheduledAt: '2026-12-01T12:00:00Z' }])
  assert.equal(state.items.find(row => row.id === ideaR.target).status, 'outline')
  assert.equal(done.status, 'ready')
  applyOps(state, [{ op: 'schedule_item', id: doneR.target, scheduledAt: null }])
  assert.equal(done.status, 'draft')
  applyOps(state, [{ op: 'update_item', id: doneR.target, status: 'published' }, { op: 'schedule_item', id: doneR.target, scheduledAt: null }])
  assert.equal(done.status, 'published')
  const [media] = applyOps(state, [{ op: 'add_item', kind: 'image', media: { src: 'media-desk/files/x.png' } }]).receipts
  assert.match(state.items.find(row => row.id === media.target).title, /的图片$/)
})

test('生图被限流（429）时会等一会儿再试，最多三次', async () => {
  const calls = { s1: 0, other: 0 }
  const generate = async (_, prompt) => {
    if (prompt.includes('s1')) {
      calls.s1 += 1
      if (calls.s1 < 3) throw new Error('请求太频繁或额度不足（429）')
    } else calls.other += 1
    return { buffer: PNG, ext: '.png' }
  }
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'd' } : { text: '# T\n正文', model: 'd' })
  const { dir, store, producer } = await producerFixture({ callText, generate })
  producer.retryScale = 0.001
  try {
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    const p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(calls.s1, 3)
    assert.equal(p.shots[0].status, 'done')
    assert.ok(p.shots.every(row => row.status === 'done'))
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('撤销只撤回那一步：之后生成的成稿和画好的图不受影响', async () => {
  const { Store, revertChange } = await import('../src/store.js')
  const dir = await mkdtemp(join(tmpdir(), 'md-undo-'))
  try {
    const store = new Store(dir)
    const state = await store.read()
    const id = state.items[0].id
    // 1. 切换风格（可撤销）
    await store.mutate('切换风格', (draft) => { draft.activeStyleId = 'preset_travel' })
    // 2. 之后生成了成稿（不可撤销的后台写入）
    await store.mutate('成稿', (draft) => { draft.items[0].production = { status: 'done', title: '原标题', shots: [{ no: 1, prompt: 'a', status: 'done', src: 'old.png' }] } }, { undoable: false })
    // 3. 对话改了标题和第 1 镜的画面（可撤销）
    await store.mutate('对话', (draft) => { const p = draft.items[0].production; p.title = '新标题'; p.shots[0].prompt = 'b'; p.shots[0].status = 'running' })
    // 4. 第 1 镜重画完成（不可撤销）
    await store.mutate('成稿', (draft) => { const shot = draft.items[0].production.shots[0]; shot.status = 'done'; shot.src = 'new.png' }, { undoable: false })

    assert.equal(await store.undoLast(), '对话')
    let p = (await store.read()).items.find(row => row.id === id).production
    assert.equal(p.title, '原标题')
    assert.equal(p.shots[0].prompt, 'a')
    assert.equal(p.shots[0].src, 'new.png')
    assert.equal(p.shots[0].status, 'done')

    assert.equal(await store.undoLast(), '切换风格')
    const after = await store.read()
    assert.equal(after.activeStyleId, null)
    p = after.items.find(row => row.id === id).production
    assert.equal(p.status, 'done', '撤销切换风格不能抹掉成稿')

    // 什么都没改的操作不进撤销栈
    await store.mutate('空操作', () => {})
    assert.equal(store.undo.length, 0)

    // 新增和删除也能撤回，删掉的行回到原位
    const removed = after.items[1]
    await store.mutate('删除', (draft) => { draft.items.splice(1, 1) })
    await store.mutate('新增', (draft) => { draft.items.unshift({ id: 'new_1', title: '新灵感' }) })
    await store.undoLast()
    await store.undoLast()
    const back = await store.read()
    assert.equal(back.items.some(row => row.id === 'new_1'), false)
    assert.equal(back.items[1].id, removed.id)

    assert.deepEqual(revertChange({ a: 1 }, { a: 2 }, { a: 3 }), { a: 3 }, '之后又被改过就保留现在的值')
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('状态规则：发布时间、排期与取消排期、清空示例不留悬空数据', () => {
  const state = seed()
  const [r] = applyOps(state, [{ op: 'add_item', title: '只有灵感' }]).receipts
  const item = state.items.find(row => row.id === r.target)
  applyOps(state, [{ op: 'schedule_item', id: item.id, scheduledAt: '2026-12-01T12:00:00Z' }])
  assert.equal(item.status, 'outline')
  applyOps(state, [{ op: 'schedule_item', id: item.id, scheduledAt: null }])
  assert.equal(item.status, 'idea', '没成稿的灵感取消排期回到灵感')
  applyOps(state, [{ op: 'update_item', id: item.id, status: 'published' }])
  assert.ok(item.publishedAt, '用 update_item 发布也要记发布时间')
  applyOps(state, [{ op: 'set_status', id: item.id, status: 'draft' }])
  assert.equal(item.publishedAt, undefined, '离开已发布要清掉发布时间')
  const sample = state.items.find(row => row.sample)
  const [child] = applyOps(state, [{ op: 'add_item', title: '挂在示例下面', parentId: sample.id }, { op: 'add_metric', itemId: sample.id, platform: '抖音', date: '2026-11-01T12:00:00Z', views: 10 }]).receipts
  applyOps(state, [{ op: 'clear_samples' }])
  assert.equal(state.items.find(row => row.id === child.target).parentId, null)
  assert.equal(state.metrics.length, 0)
})

test('体裁：脚本一句一行，文章按自然段；set_format 记在状态上，成稿时带进提示词', () => {
  const state = seed()
  const item = state.items[0]
  assert.match(articlePrompts(state, item, '').system, /一句话占一行/)
  const { receipts } = applyOps(state, [{ op: 'set_format', format: 'article' }])
  assert.equal(state.draftFormat, 'article')
  assert.ok(receipts[0].text)
  const article = articlePrompts(state, item, '').system
  assert.match(article, /按自然段写/)
  assert.doesNotMatch(article, /一句话占一行/)
  // 已经开写的稿子按它自己的体裁，不跟着后来的选择变
  assert.match(articlePrompts(state, { ...item, production: { format: 'script' } }, '').system, /一句话占一行/)
  applyOps(state, [{ op: 'set_format', format: '乱写' }])
  assert.equal(state.draftFormat, 'script')
})

test('参考内容：风格卡带上断句、逻辑、讲述和衔接；原文只进正文提示词', () => {
  const style = normalizeStyle({ name: '我', logic: '先讲反例', story: '从一件小事讲起', flow: '用「然后呢」接', samples: ['一', '二', '三', '四', '五', '六', '七'] })
  assert.equal(style.samples.length, 6)
  assert.match(styleToVoice(style), /逻辑：先讲反例/)
  assert.match(styleToVoice(style), /衔接：用「然后呢」接/)
  const state = seed()
  const item = state.items[0]
  state.styles = [{ id: 'st_x', ...style, reference: '然后呢，我就真去试了。' }]
  state.activeStyleId = 'st_x'
  const { system } = articlePrompts(state, item, '')
  assert.match(system, /断句/)
  assert.match(system, /口头禅/)
  assert.match(system, /<reference>然后呢，我就真去试了。<\/reference>/)
  assert.doesNotMatch(planPrompts(state, item, { imageCount: 1, shotCount: 1 }).system, /<reference>/)
  // 手动填的语气同样按这个标准贴近
  state.activeStyleId = null
  assert.match(articlePrompts(state, item, '我说话爱用反问').system, /看问题的逻辑[\s\S]*我说话爱用反问/)
})
// —— merge_items / unmerge ——

function mergeSeed() {
  const state = seed()
  const a = { id: 'm_a', kind: 'note', title: '灵感甲', body: '甲的正文', tags: ['t1'], status: 'idea', personaIds: [], pos: { x: 1, y: 2, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null }
  const b = { id: 'm_b', kind: 'note', title: '灵感乙', body: '乙的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 3, y: 4, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null }
  state.items.push(a, b)
  return { state, a, b }
}

test('merge_items 基础：源条目删除并快照进主条目 merges', () => {
  const { state, a, b } = mergeSeed()
  const { receipts, errors } = applyOps(state, [{ op: 'merge_items', id: b.id, sources: [a.id] }])
  assert.deepEqual(errors, [])
  assert.equal(state.items.some(row => row.id === a.id), false, '源条目从 items 消失')
  assert.equal(state.items.length, 26)
  const snap = b.merges[0]
  assert.equal(snap.id, a.id)
  assert.equal(snap.title, '灵感甲')
  assert.equal(snap.body, '甲的正文')
  assert.deepEqual(snap.tags, ['t1'])
  assert.deepEqual(snap.pos, { x: 1, y: 2, r: 0 })
  assert.equal(snap.createdAt, a.createdAt)
  assert.equal(typeof snap.mergedAt, 'string')
  assert.ok(!Number.isNaN(Date.parse(snap.mergedAt)))
  assert.equal(snap.mergedFrom, '画布')
  assert.equal(receipts[0].text, '把 1 条灵感并进《灵感乙》')
  assert.equal(receipts[0].target, b.id)
  assert.equal(receipts[0].kind, 'item')
})

test('merge_items 快照是结构克隆，主条目后改不影响快照', () => {
  const { state, a, b } = mergeSeed()
  applyOps(state, [{ op: 'merge_items', id: b.id, sources: [a.id] }])
  b.title = '被改过的乙'
  assert.equal(b.merges[0].title, '灵感甲', '改主条目不动快照')
})

test('unmerge 把快照重建成灵感，快照从 merges 移除，元数据被删', () => {
  const { state, a, b } = mergeSeed()
  applyOps(state, [{ op: 'merge_items', id: b.id, sources: [a.id] }])
  const { receipts } = applyOps(state, [{ op: 'unmerge', id: b.id, snapshotId: a.id }])
  const back = state.items.find(row => row.id === a.id)
  assert.ok(back, '重建回 items')
  assert.equal(back.title, '灵感甲')
  assert.equal(back.body, '甲的正文')
  assert.deepEqual(back.tags, ['t1'])
  assert.equal(back.pos.x, 1)
  assert.equal(back.createdAt, a.createdAt)
  assert.equal(state.items.at(-1).id, a.id, '重建行放在末尾')
  assert.equal('merges' in b, false, 'merges 清空后 delete 掉键')
  assert.equal('mergedAt' in back, false)
  assert.equal('mergedFrom' in back, false)
  assert.equal('merges' in back, false)
  assert.equal(receipts[0].text, '把《灵感乙》拆出《灵感甲》')
  assert.equal(receipts[0].target, b.id)
})

test('unmerge 后 merges 空则主条目不再有 merges 键', () => {
  const { state, a, b } = mergeSeed()
  applyOps(state, [{ op: 'merge_items', id: b.id, sources: [a.id] }])
  applyOps(state, [{ op: 'unmerge', id: b.id, snapshotId: a.id }])
  assert.equal('merges' in b, false)
})

test('merge_items 展平：被并方自带的快照提升到目标 merges', () => {
  const { state, a, b } = mergeSeed()
  const c = { id: 'm_c', kind: 'note', title: '灵感丙', body: '丙的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 5, y: 6, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null }
  state.items.push(c)
  applyOps(state, [{ op: 'merge_items', id: b.id, sources: [a.id] }])
  applyOps(state, [{ op: 'merge_items', id: c.id, sources: [b.id] }])
  const merged = c.merges
  assert.equal(merged.length, 2)
  assert.equal(merged[0].id, b.id)
  assert.equal('merges' in merged[0], false, '被并方快照不带 merges 键')
  assert.equal(typeof merged[0].mergedAt, 'string')
  assert.equal(merged[1].id, a.id, '被并方内部快照按原序跟随')
  assert.equal(typeof merged[1].mergedAt, 'string')
  assert.equal(state.items.some(row => row.id === b.id), false)
  assert.equal(state.items.some(row => row.id === a.id), false)
})

test('merge_items 拒绝已发布的源，状态不变', () => {
  const { state, a, b } = mergeSeed()
  applyOps(state, [{ op: 'set_status', id: a.id, status: 'published' }])
  const { errors } = applyOps(state, [{ op: 'merge_items', id: b.id, sources: [a.id] }])
  assert.deepEqual(errors, ['已发布的内容不能被合并'])
  assert.equal(state.items.length, 27)
  assert.equal('merges' in b, false)
})

test('merge_items sources 含主自身时没有要合并的灵感', () => {
  const { state, b } = mergeSeed()
  const { errors } = applyOps(state, [{ op: 'merge_items', id: b.id, sources: [b.id] }])
  assert.deepEqual(errors, ['没有要合并的灵感'])
  assert.equal('merges' in b, false)
})

test('merge_items 全有或全无：一个源非法整个批次失败', () => {
  const { state, a, b } = mergeSeed()
  const c = { id: 'm_c', kind: 'note', title: '灵感丙', body: '丙的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 5, y: 6, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null }
  state.items.push(c)
  applyOps(state, [{ op: 'set_status', id: c.id, status: 'published' }])
  const { errors } = applyOps(state, [{ op: 'merge_items', id: b.id, sources: [c.id, a.id] }])
  assert.deepEqual(errors, ['已发布的内容不能被合并'])
  assert.equal(state.items.some(row => row.id === a.id), true, '正常源也不被并入')
  assert.equal(state.items.length, 28)
  assert.equal('merges' in b, false)
})

test('undo 撤回合并：源条目回到原位原字段', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'md-merge-undo-'))
  try {
    const store = new Store(dir)
    await store.mutate('造数', (draft) => {
      draft.items.push(
        { id: 'm_a', kind: 'note', title: '灵感甲', body: '甲的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 1, y: 2, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null },
        { id: 'm_b', kind: 'note', title: '灵感乙', body: '乙的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 3, y: 4, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null },
      )
    })
    const before = await store.read()
    const indexA = before.items.findIndex(row => row.id === 'm_a')
    await store.mutate('合并', (draft) => { applyOps(draft, [{ op: 'merge_items', id: 'm_b', sources: ['m_a'] }]) })
    const merged = await store.read()
    assert.equal(merged.items.some(row => row.id === 'm_a'), false)
    assert.equal(await store.undoLast(), '合并')
    const after = await store.read()
    assert.equal(after.items[indexA].id, 'm_a', '回到合并前的位置')
    assert.equal(after.items[indexA].title, '灵感甲')
    const main = after.items.find(row => row.id === 'm_b')
    assert.equal('merges' in main, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('undo 撤回拆出：回到合并态，mergedAt 保留', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'md-unmerge-undo-'))
  try {
    const store = new Store(dir)
    await store.mutate('造数', (draft) => {
      draft.items.push(
        { id: 'm_a', kind: 'note', title: '灵感甲', body: '甲的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 1, y: 2, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null },
        { id: 'm_b', kind: 'note', title: '灵感乙', body: '乙的正文', tags: [], status: 'idea', personaIds: [], pos: { x: 3, y: 4, r: 0 }, createdAt: NOW.toISOString(), drafts: {}, url: null, source: '', scheduledAt: null, platform: null },
      )
      applyOps(draft, [{ op: 'merge_items', id: 'm_b', sources: ['m_a'] }])
    }, { undoable: false })
    await store.mutate('拆出', (draft) => { applyOps(draft, [{ op: 'unmerge', id: 'm_b', snapshotId: 'm_a' }]) })
    const split = await store.read()
    assert.equal(split.items.some(row => row.id === 'm_a'), true)
    assert.equal('merges' in split.items.find(row => row.id === 'm_b'), false)
    assert.equal(await store.undoLast(), '拆出')
    const back = await store.read()
    assert.equal(back.items.some(row => row.id === 'm_a'), false, 'A 回到合并态就消失')
    const merges = back.items.find(row => row.id === 'm_b').merges
    assert.equal(merges.length, 1)
    assert.equal(merges[0].id, 'm_a')
    assert.equal(typeof merges[0].mergedAt, 'string', 'mergedAt 保留')
    assert.equal(merges[0].mergedFrom, '画布')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('U11 articlePrompts 把合并素材全文注进 material', () => {
  const state = seed()
  const item = state.items[0]
  item.merges = [{ id: 's1', title: '源甲', body: '甲全文'.repeat(50), kind: 'note', source: '测试', tags: ['x'], mergedAt: NOW.toISOString() }]
  const { system, user } = articlePrompts(state, item, '', null)
  const material = JSON.parse(user.match(/<material>([\s\S]*?)<\/material>/)[1])
  assert.equal(material.相关灵感.length, 1)
  assert.equal(material.相关灵感[0].标题, '源甲')
  assert.match(system, /相关灵感/)
  assert.ok(user.includes('甲全文'.repeat(50)), '正文全文在场，未截断')
})

test('U12 planPrompts 同样注入；fallbackArticle 列源片段且无合并时不变', () => {
  const state = seed()
  const item = state.items[0]
  item.merges = [{ id: 's1', title: '源甲', body: '甲全文'.repeat(50), kind: 'note', source: '测试', tags: ['x'], mergedAt: NOW.toISOString() }]
  const material = JSON.parse(planPrompts(state, item, { imageCount: 3, shotCount: 5 }).user.match(/<material>([\s\S]*?)<\/material>/)[1])
  assert.equal(material.相关灵感.length, 1)
  assert.ok(material.相关灵感[0].正文.includes('甲全文'), '正文在场')

  const draft = fallbackArticle(state, item)
  assert.match(draft, /## 相关灵感/)
  assert.match(draft, /源甲/)
  assert.ok(draft.includes('甲全文'.repeat(50).slice(0, 200)), 'body 前 200 字片段在场')

  const bare = fallbackArticle(state, { ...item, merges: undefined })
  assert.doesNotMatch(bare, /相关灵感/)
})

test('U13 compactState 通过 chatPrompts 暴露 mergedCount，不带快照正文（全局 dock 场景）', () => {
  const state = seed()
  const item = state.items[0]
  item.merges = [
    { id: 's1', title: '源甲', body: '甲正文标记串', kind: 'note', source: '测试', tags: [], mergedAt: NOW.toISOString(), mergedFrom: '画布' },
    { id: 's2', title: '源乙', body: '乙正文标记串', kind: 'note', source: '测试', tags: [], mergedAt: NOW.toISOString(), mergedFrom: '画布' },
    { id: 's3', title: '旧形态', at: NOW.toISOString(), images: [], kind: 'note' },
  ]
  const prompts = chatPrompts(state, 'x', { focusId: null, now: NOW })
  assert.match(prompts.user, /"mergedCount":2/)
  assert.doesNotMatch(prompts.user, /甲正文标记串/)
  assert.doesNotMatch(prompts.user, /乙正文标记串/)
})

test('T06 成稿页对话瘦身：<data> 只含焦点与被 @ 条目，素材正文只走 <material>', () => {
  const state = seed()
  const item = state.items[0]
  const other = state.items[1]
  other.title = '无关灵感标题甲'
  item.production = { ...revisable(), article: '独特正文' }
  const prompts = chatPrompts(state, 'x', { focusId: item.id, now: NOW })
  assert.match(prompts.user, /独特正文/)
  assert.doesNotMatch(prompts.user, /无关灵感标题甲/) // 全库其余条目不再注入
})

test('T06 实测追加：system 提示词带列举豁免（用户要求逐条说明时 reply 不受简短限制、不许谎称看不到）', () => {
  const state = seed()
  const prompts = chatPrompts(state, 'x', { focusId: state.items[0].id, now: NOW })
  assert.match(prompts.system, /reply 不受简短限制/)
  assert.match(prompts.system, /不要说看不到/)
  const dock = chatPrompts(state, 'x', { focusId: null, now: NOW })
  assert.match(dock.system, /reply 不受简短限制/)   // 全局 dock 同样受益，与 focusId 无关
})

test('T06 mentionMaterial：@ 灵感带其素材库全量快照，@ 快照只带该条，非法跳过', () => {
  const state = seed()
  const item = state.items[0]
  item.merges = [
    { id: 's1', title: '源甲', body: '甲正文标记串', kind: 'note', source: '测试', tags: ['标签一'], mergedAt: NOW.toISOString(), mergedFrom: '画布' },
  ]
  // 给 item.merges 挂到被 @ 的灵感上（merges 在 item 上，不是 item2）
  const item2 = state.items[1]
  item2.merges = item.merges
  // @ 一级灵感 → 统一形状 {标题,正文,类型,来源,标签,子素材}，子素材 = merges 全量（拍板：@ 总需求带所有子素材）
  const m1 = mentionMaterial(state, [{ id: item2.id, title: item2.title }])
  assert.equal(m1.length, 1)
  assert.equal(m1[0].标题, item2.title)
  assert.ok(m1[0].正文 !== undefined)
  assert.ok(Array.isArray(m1[0].子素材) && m1[0].子素材.length >= 1, '总需求带全部子素材')
  // @ 二级快照 → 同形状，子素材为 null
  const m2 = mentionMaterial(state, [{ id: 's1', title: '源甲' }])
  assert.match(JSON.stringify(m2), /甲正文标记串/)
  assert.equal(m2[0].子素材, null)
  // 两类形状字段完全一致（用户拍板：@ 什么都传一致结构）
  assert.deepEqual(Object.keys(m1[0]).sort(), Object.keys(m2[0]).sort())
  // 非法 id 与混合：命中的留下，未命中的静默跳过
  const m3 = mentionMaterial(state, [{ id: '不存在', title: 'x' }, { id: item2.id, title: item2.title }])
  assert.equal(m3.length, 1)
  // 全非法 → null
  assert.equal(mentionMaterial(state, [{ id: '不存在', title: 'x' }]), null)
})

test('T06 <data> 被引条目只留 id（正文在 <material> 不双写）', () => {
  const state = seed()
  const item = state.items[0]
  const other = state.items[1]
  other.title = '被引灵感标题丁'
  other.body = '被引灵感正文标记'
  item.production = { ...revisable() }
  const prompts = chatPrompts(state, 'x', { focusId: item.id, now: NOW, mentions: [{ id: other.id, title: other.title }] })
  const data = /<data>([\s\S]*?)<\/data>/.exec(prompts.user)[1]
  const items = JSON.parse(data).items
  assert.equal(items.length, 2)
  const mentioned = items.find(i => i.id === other.id)
  // 只留 id，无标题/正文双写
  assert.deepEqual(mentioned, { id: other.id })
  // material 里仍是全文
  assert.match(prompts.user, /<material>.*被引灵感正文标记/)
})

test('T06 chatPrompts 成稿页 @ 后 <material> 注入被引内容，未 @ 时无 <material>', () => {
  const state = seed()
  const item = state.items[0]
  const other = state.items[1]
  other.body = '被引灵感正文标记'
  item.production = { ...revisable() }
  const withMention = chatPrompts(state, 'x', { focusId: item.id, now: NOW, mentions: [{ id: other.id, title: other.title }] })
  assert.match(withMention.user, /<material>.*被引灵感正文标记/)
  const noMention = chatPrompts(state, 'x', { focusId: item.id, now: NOW })
  assert.doesNotMatch(noMention.user, /<material>/)
})

test('T06 全局 dock（focusId 空）提示词保持全库 compactState', () => {
  const state = seed()
  state.items[1].title = '无关灵感标题乙'
  const prompts = chatPrompts(state, 'x', { focusId: null, now: NOW })
  assert.match(prompts.user, /无关灵感标题乙/)
})

test('T06 标题字数提示词区间化', () => {
  const state = seed()
  assert.match(planPrompts(state, state.items[0], { imageCount: 2, shotCount: 2 }).system, /18 到 28 字/)
  assert.match(articlePrompts(state, state.items[0], null, null).system, /18 到 28 字/)
})

test('U14 mergedMaterial 对旧形态容错', () => {
  const legacy = { id: 'x', title: '旧', at: NOW.toISOString(), images: [], kind: 'note' }
  assert.equal(mergedMaterial({ merges: [legacy] }), null)
  const fresh = { id: 'y', title: '新', body: '新的正文', kind: 'note', mergedAt: NOW.toISOString() }
  const mixed = mergedMaterial({ merges: [legacy, fresh] })
  assert.equal(mixed.length, 1)
  assert.equal(mixed[0].标题, '新')
  assert.equal(mergedMaterial({}), null)
  assert.equal(mergedMaterial(null), null)
})

// ===== T05 文章特化：op 层 =====
test('update_production 指定主图 coverSrc，空串清除', () => {
  const state = seed()
  const it = state.items[0]
  it.production = { status: 'done', title: 'T', article: '', cover: { src: 'media-desk/files/a.jpg', status: 'done' }, shots: [] }
  applyOps(state, [{ op: 'update_production', id: it.id, coverSrc: 'media-desk/files/b.jpg' }])
  assert.equal(it.production.coverSrc, 'media-desk/files/b.jpg')
  applyOps(state, [{ op: 'update_production', id: it.id, coverSrc: '' }])
  assert.equal(it.production.coverSrc, undefined)
})
test('update_production shotSrc 替换分镜图并备份 originalSrc，连续替换不丢原图，空串还原', () => {
  const state = seed()
  const it = state.items[0]
  it.production = { status: 'done', title: 'T', article: '', shots: [{ no: 1, visual: '', voice: '', status: 'done', src: 'media-desk/files/s1.jpg' }] }
  applyOps(state, [{ op: 'update_production', id: it.id, shotSrc: { index: 0, src: 'media-desk/files/x.jpg' } }])
  assert.equal(it.production.shots[0].src, 'media-desk/files/x.jpg')
  assert.equal(it.production.shots[0].originalSrc, 'media-desk/files/s1.jpg')
  applyOps(state, [{ op: 'update_production', id: it.id, shotSrc: { index: 0, src: 'media-desk/files/y.jpg' } }])
  assert.equal(it.production.shots[0].originalSrc, 'media-desk/files/s1.jpg') // 仍是最初原图
  applyOps(state, [{ op: 'update_production', id: it.id, shotSrc: { index: 0, src: '' } }])
  assert.equal(it.production.shots[0].src, 'media-desk/files/s1.jpg')
  assert.equal(it.production.shots[0].originalSrc, undefined)
})
test('update_production shotSrc 越界报错、shotText 编辑 visual/voice', () => {
  const state = seed()
  const it = state.items[0]
  it.production = { status: 'done', title: 'T', article: '', shots: [{ no: 1, visual: 'a', voice: 'b', status: 'done' }] }
  assert.match(applyOps(state, [{ op: 'update_production', id: it.id, shotSrc: { index: 5, src: 'x' } }]).errors.join(), /找不到/)
  applyOps(state, [{ op: 'update_production', id: it.id, shotText: { index: 0, visual: '画面1', voice: '文案1' } }])
  assert.equal(it.production.shots[0].visual, '画面1')
  assert.equal(it.production.shots[0].voice, '文案1')
})
test('delete_shot 删格序号前移可撤销，add_shot 末尾追加', () => {
  const state = seed()
  const it = state.items[0]
  it.production = { status: 'done', title: 'T', article: '', shots: [
    { no: 1, visual: 'v1', voice: 'w1', status: 'done', src: 'a' },
    { no: 2, visual: 'v2', voice: 'w2', status: 'done', src: 'b', originalSrc: 'b0' },
    { no: 3, visual: 'v3', voice: 'w3', status: 'done', src: 'c' },
  ] }
  applyOps(state, [{ op: 'delete_shot', id: it.id, index: 0 }])
  assert.equal(it.production.shots.length, 2)
  assert.deepEqual(it.production.shots.map(s => s.no), [1, 2])
  assert.equal(it.production.shots[0].originalSrc, 'b0') // 原第二格连同 originalSrc 前移
  applyOps(state, [{ op: 'add_shot', id: it.id }])
  assert.equal(it.production.shots.length, 3)
  assert.equal(it.production.shots[2].no, 3)
  assert.equal(it.production.shots[2].status, 'idle')
  assert.equal(it.production.shots[2].src, undefined)
  assert.match(applyOps(state, [{ op: 'delete_shot', id: it.id, index: 9 }]).errors.join(), /找不到/)
})

test('T05 边界：add_shot 无成稿报错、shotText 越界进 errors', () => {
  const state = seed()
  const it = state.items[0]
  const r0 = applyOps(state, [{ op: 'add_shot', id: it.id }])
  assert.match(r0.errors.join(), /还没有成稿/)
  it.production = { status: 'done', title: 'T', article: '', shots: [{ no: 1, visual: '', voice: '', status: 'done' }] }
  const r = applyOps(state, [{ op: 'update_production', id: it.id, shotText: { index: 9, visual: 'x' } }])
  assert.match(r.errors.join(), /找不到/)
})

// ---------- T08 发布采集 ----------

const NOTE_OUTPUT = {
  status: 'COMPLETED',
  cost: { value: 0.005556 },
  output: {
    results: {
      id: 'note_1', url: 'https://www.xiaohongshu.com/discovery/item/abc123?xsec_token=fresh',
      title: '第一篇笔记', text: '正文内容',
      like_count: 34, collect_count: 5, comment_count: 6, share_count: 1,
      posted_at: '2026-12-10T10:00:00+08:00',
      cover_url: 'https://93.184.216.34/cover.jpg',
      tags: ['旅行', '随笔'], author_name: '作者甲', comments_preview: [],
    },
  },
}

function noteRun(overrides = {}) {
  const calls = []
  const respond = () => ({ ...NOTE_OUTPUT, ...overrides })
  const run = async (args) => {
    calls.push(args)
    return respond()
  }
  return { run, calls }
}

test('T08 fetchNote：output.results 对象形态 normalize，互动数缺失即 null', async () => {
  const { fetchNote } = await import('../src/monid.js')
  const { run, calls } = noteRun()
  const note = await fetchNote('小红书', 'https://www.xiaohongshu.com/discovery/item/abc123?xsec_token=keep', run)
  assert.deepEqual([note.title, note.body, note.likeCount, note.collectCount, note.commentCount, note.shareCount], ['第一篇笔记', '正文内容', 34, 5, 6, 1])
  assert.equal(note.canonicalUrl, 'https://www.xiaohongshu.com/discovery/item/abc123?xsec_token=fresh', 'canonicalUrl 用返回值')
  assert.equal(note.publishedAt, new Date('2026-12-10T10:00:00+08:00').toISOString())
  assert.equal(note.coverUrl, 'https://93.184.216.34/cover.jpg')
  assert.deepEqual(note.tags, ['旅行', '随笔'])
  assert.equal(note.authorName, '作者甲')
  assert.equal(note.cost, 0.005556)
  // everyinfra 走 -i 传 body，不是 --query
  const argv = calls[0]
  assert.equal(argv[argv.indexOf('-p') + 1], 'everyinfra')
  assert.equal(argv[argv.indexOf('-e') + 1], '/xiaohongshu/note')
  assert.deepEqual(JSON.parse(argv[argv.indexOf('-i') + 1]), { url: 'https://www.xiaohongshu.com/discovery/item/abc123?xsec_token=keep' })
  assert.equal(argv.includes('--query'), false)

  // topics 兜底、坏互动数 → null
  const topic = await fetchNote('小红书', 'u', async () => ({ status: 'COMPLETED', cost: { value: 0 }, output: { results: { title: 't', topics: [1, 'a'], like_count: 'x', collect_count: 1.5 } } }))
  assert.deepEqual(topic.tags, ['a'])
  assert.equal(topic.likeCount, null)
  assert.equal(topic.collectCount, 2)

  // 互动数全空 → 404 私密/删除
  await assert.rejects(
    fetchNote('小红书', 'u', async () => ({ status: 'COMPLETED', cost: { value: 0 }, output: { results: { title: 't' } } })),
    err => err.status === 404 && /读不到公开数据/.test(err.message),
  )
  // 非小红书平台 → 400
  await assert.rejects(fetchNote('抖音', 'u', async () => assert.fail('不该调用')), err => err.status === 400 && /还没接/.test(err.message))
  // run 失败状态原样抛出
  await assert.rejects(fetchNote('小红书', 'u', async () => ({ status: 'BLOCKED' })), /预算限制/)
})

async function hostFixture(run) {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-t08-'))
  const beforeHome = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  try {
    const ctx = { get: () => undefined, effect: fn => fn(), webServer: { register: () => {} } }
    const store = new Store(dir)
    const desk = { settings: { read: async () => ({}) }, producer: { ready: () => false }, monid: null }
    await run({ store, desk, dir })
  } finally {
    if (beforeHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = beforeHome
    await rm(dir, { recursive: true, force: true })
  }
}

test('T08 路由：C1 原子回写（url/platform/status/publishedAt/metrics 无 views）+ C2 saves 映射 + C7 回执', async () => {
  const { publishCollectRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    const [r] = applyOps(await store.read(), [{ op: 'add_item', title: '还没发' }]).receipts
    const before = await store.read()
    assert.equal(before.items.find(row => row.id === r.target).status, 'idea')
    const { run } = noteRun()
    desk.monid = run
    const result = await publishCollectRoute(null, store, desk, { itemId: r.target, url: '快看这篇 https://www.xiaohongshu.com/discovery/item/abc123?xsec_token=old 分享给你' })
    const item = (await store.read()).items.find(row => row.id === r.target)
    assert.equal(item.status, 'published')
    assert.equal(item.platform, '小红书')
    assert.equal(item.url, 'https://www.xiaohongshu.com/discovery/item/abc123?xsec_token=fresh')
    assert.ok(item.publishedAt, 'publishedAt 已记录')
    const rows = (await store.read()).metrics.filter(row => row.itemId === r.target)
    assert.equal(rows.length, 1)
    assert.deepEqual([rows[0].likes, rows[0].comments, rows[0].shares, rows[0].saves], [34, 6, 1, 5])
    assert.equal('views' in rows[0], false, '不传 views 就没有 views 键（不造数）')
    assert.deepEqual([result.title, result.likes, result.comments, result.saves, result.shares], ['第一篇笔记', 34, 6, 5, 1])
    assert.equal(result.cost, 0.005556)
    // 回执：三个 op 回执 + 一条人工采集摘要
    const state = await store.read()
    const entry = state.chat.at(-1)
    assert.ok(entry === undefined, '路由不写 chat')
  })
})

test('T08 B1 非平台链接 → 400 零写入；B2 SSRF → 400；链接为空 → 400；条目不存在 → 404', async () => {
  const { publishCollectRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    const [r] = applyOps(await store.read(), [{ op: 'add_item', title: '一条' }]).receipts
    desk.monid = async () => assert.fail('不该调用 Monid')
    const snapshot = JSON.stringify(await store.read())
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://example.com/note/1' }), err => err.status === 400 && /还没接/.test(err.message))
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: r.target, url: 'http://127.0.0.1:4311/x' }), err => err.status === 400 && /安全检查/.test(err.message))
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: r.target, url: 'http://10.0.0.3/private' }), err => err.status === 400)
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: r.target, url: '   没有链接的一句话   ' }), err => err.status === 400 && /没在内容里找到链接/.test(err.message))
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: 'nope', url: 'https://www.xiaohongshu.com/discovery/item/x' }), err => err.status === 404 && /没找到这条内容/.test(err.message))
    assert.equal(JSON.stringify(await store.read()), snapshot, '全部拒绝路径零写入')
    assert.equal(store.undo.length, 0, '撤销栈无新格')
  })
})

test('T08 B4 并发锁 → 409；B6 采集失败零写入', async () => {
  const { publishCollectRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    const [r] = applyOps(await store.read(), [{ op: 'add_item', title: '一条' }]).receipts
    let release
    const gate = new Promise(resolve => { release = resolve })
    desk.monid = async () => { await gate; return NOTE_OUTPUT }
    const first = publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' })
    await new Promise(resolve => setTimeout(resolve, 20))
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' }), err => err.status === 409 && /上一个采集/.test(err.message))
    release()
    await first
    assert.equal(desk.collecting, false, 'finally 释放锁')

    // 非 COMPLETED 状态 → 错误抛出、零写入（先记成功后的快照，失败后应原样）
    const settled = JSON.stringify(await store.read())
    desk.monid = async () => ({ status: 'RUNNING' })
    await assert.rejects(publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' }), err => err.status === 502 && /没跑完/.test(err.message))
    const state = await store.read()
    assert.equal(JSON.stringify(state), settled, '失败零写入')
    assert.equal(desk.collecting, false, '失败路径也释放锁')
  })
})

test('T08 C3 撤销往返：一步全退、重做（再采）全回', async () => {
  const { publishCollectRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    const [r] = applyOps(await store.read(), [{ op: 'add_item', title: '还没发' }]).receipts
    const before = JSON.stringify(await store.read())
    desk.monid = (await noteRun()).run
    await publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' })
    const after = await store.read()
    assert.equal(after.items.find(row => row.id === r.target).status, 'published')
    assert.equal(await store.undoLast(), store.undo.at(-1)?.label ?? '采集发布数据：第一篇笔记')
    const undone = await store.read()
    assert.equal(JSON.stringify(undone), before, '撤销一步全退：条目字段、状态、metrics 行全部还原')
    assert.equal(undone.items.find(row => row.id === r.target).status, 'idea')
    assert.equal(undone.metrics.some(row => row.itemId === r.target), false)
    // 重做：再采一次全部回来
    desk.monid = (await noteRun()).run
    await publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' })
    const redone = await store.read()
    assert.equal(redone.items.find(row => row.id === r.target).status, 'published')
    assert.equal(redone.metrics.filter(row => row.itemId === r.target).length, 1)
  })
})

test('T08 C5 publishedAt 保留：已发布重采追加第二行趋势点', async () => {
  const { publishCollectRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    const [r] = applyOps(await store.read(), [{ op: 'add_item', title: '已发布', status: 'published' }]).receipts
    const item = (await store.read()).items.find(row => row.id === r.target)
    const first = item.publishedAt
    desk.monid = (await noteRun()).run
    await publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' })
    const after = (await store.read()).items.find(row => row.id === r.target)
    assert.equal(after.publishedAt, first, 'publishedAt 不变')
    // 首采行记发布日，重采再追加一行（趋势点），首行不动
    await publishCollectRoute(null, store, desk, { itemId: r.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' })
    const rows = (await store.read()).metrics.filter(row => row.itemId === r.target)
    assert.equal(rows.length, 2, 'metrics 两行，首行不动')
    assert.equal(after.publishedAt, first, '重采后 publishedAt 仍是原值')
  })
})

test('T08 C6 tags 合并去重；C4 封面只在无 media 时落盘', async () => {
  const { publishCollectRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    const [a, b] = applyOps(await store.read(), [{ op: 'add_item', title: '甲', tags: ['旅行', '旧tag'] }, { op: 'add_item', title: '乙', media: { src: 'media-desk/files/own.png' } }]).receipts
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])
    const { run } = noteRun()
    desk.monid = run
    await publishCollectRoute(null, store, desk, { itemId: a.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' }, { saveCover: async (raw, filesDir) => { const { writeFile } = await import('node:fs/promises'); const { join } = await import('node:path'); const name = 'c_test.png'; await writeFile(join(filesDir, name), png); return `media-desk/files/${name}` } })
    const itemA = (await store.read()).items.find(row => row.id === a.target)
    assert.deepEqual(itemA.tags, ['旅行', '旧tag', '随笔'], '合并去重，新 tag 进来')
    assert.match(itemA.media?.src ?? '', /^media-desk\/files\/c_.*\.png$/, '无 media 时封面落盘')

    // 全重复 tags：update_item 不带 tags（此处只验证合并结果无重复）
    await publishCollectRoute(null, store, desk, { itemId: b.target, url: 'https://www.xiaohongshu.com/discovery/item/abc123' }, { saveCover: async () => null })
    const itemB = (await store.read()).items.find(row => row.id === b.target)
    assert.equal(itemB.media.src, 'media-desk/files/own.png', '已有 media 不覆盖')
    assert.deepEqual(itemB.tags, ['旅行', '随笔'])
  })
})

// ---------- T09 存储清理 ----------
test('T09 collectRefs：state 全量 JSON 引用收集（含新字段自动覆盖）', async () => {
  const { collectRefs } = await import('../src/storage.js')
  const state = {
    items: [
      { media: { src: 'media-desk/files/a.png', poster: 'media-desk/files/a-poster.jpg' } },
      { production: { cover: { src: 'media-desk/files/b.jpg' }, coverSrc: 'media-desk/files/c.jpg', images: [{ src: 'media-desk/files/d.png' }], shots: [{ src: 'media-desk/files/e.png' }] } },
      { merges: [{ media: { src: 'media-desk/files/f.png' } }] },
    ],
    // 不在已知字段清单里的位置也命中——这是正则方案的卖点
    futureField: { somewhere: 'media-desk/files/g.webp' },
  }
  const refs = collectRefs(state)
  assert.deepEqual([...refs].sort(), ['a-poster.jpg', 'a.png', 'b.jpg', 'c.jpg', 'd.png', 'e.png', 'f.png', 'g.webp'])
  assert.equal(collectRefs(null).size, 0)
})

test('T09 collectUndoRefs：撤销栈快照内引用不算孤儿', async () => {
  const { collectUndoRefs } = await import('../src/storage.js')
  const entries = [
    { label: '删条目', before: JSON.stringify({ items: [{ media: { src: 'media-desk/files/g.png' } }] }), after: JSON.stringify({ items: [] }) },
    { label: '无媒体', before: '{"a":1}', after: '{"a":2}' },
    null,
  ]
  assert.deepEqual([...collectUndoRefs(entries)], ['g.png'])
  assert.equal(collectUndoRefs(undefined).size, 0, '栈为空/缺方法时容错')
  // store 侧接缝：mutate 一次带媒体引用的 op，undo 栈快照里能抽出来
  const { Store } = await import('../src/store.js')
  const store = new Store(await mkdtemp(join(tmpdir(), 't09-store-')))
  try {
    await store.mutate('改', draft => { draft.items[0].media = { src: 'media-desk/files/h.png' }; return draft })
    assert.ok(store.getUndoRefs().has('h.png'))
  } finally { await rm(store.root, { recursive: true, force: true }) }
})

test('T09 scanOrphans：在用/孤儿/5分钟内三分；.trash 与隐藏文件跳过', async () => {
  const { scanOrphans } = await import('../src/storage.js')
  const dir = await mkdtemp(join(tmpdir(), 't09-scan-'))
  try {
    await writeFile(join(dir, 'live.png'), 'x')
    await writeFile(join(dir, 'orphan.png'), 'hello!')
    await writeFile(join(dir, 'fresh.png'), 'x')
    await writeFile(join(dir, '.hidden.png'), 'x')
    await mkdir(join(dir, '.trash'))
    await writeFile(join(dir, '.trash', 'old.png'), 'x')
    const old = new Date(Date.now() - 10 * 60000)
    for (const f of ['live.png', 'orphan.png']) await utimes(join(dir, f), old, old)
    const orphans = await scanOrphans(dir, new Set(['live.png']), new Date())
    assert.deepEqual(orphans.map(o => o.file), ['orphan.png'], 'fresh（5 分钟内）与隐藏/.trash 跳过')
    assert.equal(orphans[0].size, 6)
    // 目录里若混进子目录也不算（entry.isFile 过滤）；live 集为空时 live.png 也成孤儿
    await mkdir(join(dir, 'subdir'))
    assert.deepEqual((await scanOrphans(dir, new Set(), new Date())).map(o => o.file), ['live.png', 'orphan.png'])
    // 目录不存在 → 空数组不炸
    assert.deepEqual(await scanOrphans(join(dir, 'nope'), new Set(), new Date()), [])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('T09 cleanUp：孤儿挪 .trash + 重名 .bak + 过期 unlink；purgeExpiredTrash 只清回收站', async () => {
  const { cleanUp, purgeExpiredTrash } = await import('../src/storage.js')
  const dir = await mkdtemp(join(tmpdir(), 't09-clean-'))
  try {
    await writeFile(join(dir, 'o1.png'), 'x')
    await writeFile(join(dir, 'o2.png'), 'yy')
    await mkdir(join(dir, '.trash'))
    await writeFile(join(dir, '.trash', 'o1.png'), 'old')
    await writeFile(join(dir, '.trash', 'ancient.png'), 'x')
    const ancient = new Date(Date.now() - 40 * 86400000)
    await utimes(join(dir, '.trash', 'ancient.png'), ancient, ancient)
    const r = await cleanUp(dir, [{ file: 'o1.png', size: 1 }, { file: 'o2.png', size: 2 }], new Date())
    assert.equal(r.moved, 2)
    assert.equal(r.movedBytes, 3)
    assert.equal(r.purged, 1, 'ancient.png 过期删除')
    assert.equal(r.purgedBytes, 1)
    const trashFiles = (await readdir(join(dir, '.trash'))).sort()
    assert.equal(trashFiles.includes('ancient.png'), false, '过期文件已物理删除')
    assert.equal(trashFiles.includes('o2.png'), true, '无撞名直接挪入')
    assert.ok(trashFiles.some(f => f.startsWith('o1.png.bak-')), '撞名加 .bak-时间戳')
    assert.deepEqual((await readdir(dir)).filter(f => f !== '.trash'), [], '孤儿已离开 files/')
    // purgeExpiredTrash：30 天内不动
    await writeFile(join(dir, '.trash', 'recent.png'), 'x')
    const p = await purgeExpiredTrash(dir, new Date())
    assert.deepEqual(p, { purged: 0, purgedBytes: 0 })
    assert.ok((await readdir(join(dir, '.trash'))).includes('recent.png'))
    // 无 .trash 目录也不炸
    const bare = await mkdtemp(join(tmpdir(), 't09-bare-'))
    try { assert.deepEqual(await purgeExpiredTrash(bare, new Date()), { purged: 0, purgedBytes: 0 }) }
    finally { await rm(bare, { recursive: true, force: true }) }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('T09 emptyTrash：.trash 全部物理删除（无视 30 天）；空/无目录返回 0', async () => {
  const { emptyTrash } = await import('../src/storage.js')
  const dir = await mkdtemp(join(tmpdir(), 't09-empty-'))
  try {
    await mkdir(join(dir, '.trash'))
    await writeFile(join(dir, '.trash', 'a.png'), '123')
    await writeFile(join(dir, '.trash', 'b.jpg'), '12')
    await writeFile(join(dir, '.trash', 'c.webp'), '1')
    // 刚挪入的也删——emptyTrash 不看 mtime，用户点了确认就是全删
    const fresh = new Date()
    await utimes(join(dir, '.trash', 'a.png'), fresh, fresh)
    const r = await emptyTrash(dir)
    assert.equal(r.purged, 3)
    assert.equal(r.purgedBytes, 6)
    assert.deepEqual(await readdir(join(dir, '.trash')), [], '目录还在但已清空')
    // 空目录 → 0；目录不存在 → 也不炸
    assert.deepEqual(await emptyTrash(dir), { purged: 0, purgedBytes: 0 })
    const bare = await mkdtemp(join(tmpdir(), 't09-empty-bare-'))
    try { assert.deepEqual(await emptyTrash(bare), { purged: 0, purgedBytes: 0 }) }
    finally { await rm(bare, { recursive: true, force: true }) }
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('T09 路由：POST storage/empty-trash 后 .trash 清空、账目 trash 归零', async () => {
  const { storageEmptyTrashRoute } = await import('../src/host.js')
  await hostFixture(async ({ store }) => {
    await store.read()
    await writeFile(join(store.filesDir, 'live.png'), '1234')
    await mkdir(join(store.filesDir, '.trash'))
    await writeFile(join(store.filesDir, '.trash', 'x.png'), '12')
    await writeFile(join(store.filesDir, '.trash', 'y.png'), '123')
    await store.mutate('引用', draft => { draft.items = [{ id: 'i1', media: { src: 'media-desk/files/live.png' } }]; return draft })
    const r = await storageEmptyTrashRoute(store)
    assert.equal(r.purged, 2)
    assert.equal(r.purgedBytes, 5)
    assert.deepEqual(r.trash, { bytes: 0, count: 0, expired: { bytes: 0, count: 0 } }, '回收站账目归零')
    assert.equal(r.used.count, 1, '在用文件不受影响')
    assert.deepEqual((await readdir(join(store.filesDir, '.trash'))), [], '.trash 物理清空')
  })
})

test('T09 cleanUp C1：老孤儿挪入 .trash 后不被同请求 purge（mtime 重置为挪入时刻）', async () => {
  const { cleanUp } = await import('../src/storage.js')
  const dir = await mkdtemp(join(tmpdir(), 't09-old-'))
  try {
    // 40 天前生成、引用早已删除的老孤儿——正是 README 实测的主力场景
    await writeFile(join(dir, 'veteran.png'), 'x')
    const ancient = new Date(Date.now() - 40 * 86400000)
    await utimes(join(dir, 'veteran.png'), ancient, ancient)
    const now = new Date()
    const r = await cleanUp(dir, [{ file: 'veteran.png', size: 1 }], now)
    assert.equal(r.moved, 1)
    assert.equal(r.purged, 0, '挪入的老孤儿不能在同一请求内被物理删除')
    const trashFiles = (await readdir(join(dir, '.trash'))).filter(f => !f.startsWith('.'))
    assert.deepEqual(trashFiles, ['veteran.png'], '误删可找回承诺：文件仍在回收站')
    const info = await stat(join(dir, '.trash', 'veteran.png'))
    assert.ok(Math.abs(info.mtimeMs - now.getTime()) < 60000, '回收站时钟已重置：mtime ≈ 挪入时刻，30 天倒计时从此起算')
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('T09 路由：GET storage/stats 三行账目与文件系统一致；POST storage/clean 后孤儿归零、undo 豁免', async () => {
  const { storageStatsRoute, storageCleanRoute } = await import('../src/host.js')
  await hostFixture(async ({ store, desk }) => {
    await store.read() // 先建 files/ 目录
    // 引用：state 引用 live.png；undo 栈引用 undo.png
    await writeFile(join(store.filesDir, 'live.png'), '1234')
    await writeFile(join(store.filesDir, 'undo.png'), '12')
    await writeFile(join(store.filesDir, 'orphan.png'), '123456')
    await writeFile(join(store.filesDir, 'orphan2.png'), '1')
    await writeFile(join(store.filesDir, 'fresh.png'), '1')
    await mkdir(join(store.filesDir, '.trash'))
    await writeFile(join(store.filesDir, '.trash', 'tr.png'), '123')
    await writeFile(join(store.filesDir, '.trash', 'stale.png'), '12')
    const stale = new Date(Date.now() - 40 * 86400000)
    await utimes(join(store.filesDir, '.trash', 'stale.png'), stale, stale)
    const old = new Date(Date.now() - 10 * 60000)
    for (const f of ['live.png', 'undo.png', 'orphan.png', 'orphan2.png']) await utimes(join(store.filesDir, f), old, old)

    await store.mutate('引用', draft => { draft.items = [{ id: 'i1', media: { src: 'media-desk/files/live.png' } }]; return draft })
    // 删条目场景（验收 5）：i2 挂 undo.png，随即删掉——state 不再引用它，
    // 但撤销栈两格快照（加图后的 after、删图前的 before）都留着 undo.png，必须豁免
    await store.mutate('加图', draft => { draft.items.push({ id: 'i2', media: { src: 'media-desk/files/undo.png' } }); return draft })
    await store.mutate('删图', draft => { draft.items = draft.items.filter(row => row.id !== 'i2'); return draft })

    const stats = await storageStatsRoute(store)
    assert.deepEqual(stats.used, { bytes: 6, count: 2 }, '在用 = state 引用 + 撤销栈豁免（live.png 4B + undo.png 2B）')
    // 预期孤儿 = orphan.png(6B) + orphan2.png(1B)；fresh 未过 5 分钟窗口
    assert.deepEqual(stats.orphan, { bytes: 7, count: 2 }, '孤儿 = orphan.png(6B) + orphan2.png(1B)，undo.png 豁免、fresh 未过期')

    // storage/clean：孤儿挪回收站；撤销栈内的文件即便变成引用外也不许动（豁免保护撤销场景）
    const cleaned = await storageCleanRoute(store)
    assert.equal(cleaned.moved, 2)
    assert.equal(cleaned.movedBytes, 7)
    assert.equal(cleaned.purged, 1, 'stale.png 过期物理删除')
    assert.equal(cleaned.used.bytes, 6, '清理后账目重算：live + undo 豁免仍在')
    assert.equal(cleaned.trash.expired.count, 0, '过期项清完')
    const after = (await readdir(join(store.filesDir))).filter(f => f !== '.trash').sort()
    assert.deepEqual(after, ['fresh.png', 'live.png', 'undo.png'], 'fresh 未到期保留；live/undo 保留（undo 豁免生效）')
    const trash = (await readdir(join(store.filesDir, '.trash'))).sort()
    assert.deepEqual(trash, ['orphan.png', 'orphan2.png', 'tr.png'], '孤儿全部挪入 .trash（tr.png 原有未过期项保留）')
  })
})

// ---------- T10 模板驱动成稿 ----------
const T10_RULE = JSON.stringify({
  single: { shots: [{ shot: '实拍', visual: '酒款实拍：{title} 酒瓶正面照，标签清晰' }, { shot: 'UT评分', visual: 'Untappd 页面截图，显示 {ut} 分' }] },
  collection: { shots: [{ shot: '合照', visual: '全部酒款合照实拍' }, { shot: '实拍', visual: '{item} 酒款实拍' }] },
})
const T10_STRUCTURE = '单酒版：…\n合集版：…'

function t10State(styleFields = {}) {
  const state = seed()
  const { receipts } = applyOps(state, [{ op: 'add_style', name: '当个事儿办', structure: T10_STRUCTURE, ...styleFields }])
  applyOps(state, [{ op: 'set_style', id: receipts[0].target }])
  return state
}

test('T10 parseShotRule：正常/坏 JSON/缺组/空 shots/字段非字符串各自返回', () => {
  assert.deepEqual(parseShotRule({ shotRule: T10_RULE }), JSON.parse(T10_RULE))
  // 只有 single 一组也合法
  const half = JSON.stringify({ single: { shots: [{ shot: '实拍', visual: 'v' }] } })
  assert.deepEqual(parseShotRule({ shotRule: half }), JSON.parse(half))
  assert.equal(parseShotRule({ shotRule: '{bad json' }), null, '坏 JSON')
  assert.equal(parseShotRule({ shotRule: '{}' }), null, 'single/collection 一组都没有')
  assert.equal(parseShotRule({ shotRule: JSON.stringify({ single: { shots: [] } }) }), null, 'shots 空数组')
  assert.equal(parseShotRule({ shotRule: JSON.stringify({ single: { shots: [{ shot: 1, visual: 'v' }] } }) }), null, 'shot 非字符串')
  assert.equal(parseShotRule({ shotRule: JSON.stringify({ collection: { shots: [{ shot: 'a' }] } }) }), null, 'visual 缺失')
  assert.equal(parseShotRule({ shotRule: '"text"' }), null, '非对象')
  assert.equal(parseShotRule({}), null, '未配置 shotRule')
  assert.equal(parseShotRule(null), null, '无风格卡')
})

test('T10 detectTemplateMode：双标记 true、缺一 false、空 structure false', () => {
  assert.equal(detectTemplateMode({ structure: '单酒版…合集版…' }), true)
  assert.equal(detectTemplateMode({ structure: '单酒版…多酒版…' }), true)
  assert.equal(detectTemplateMode({ structure: '单酒版…' }), false, '只有单酒版')
  assert.equal(detectTemplateMode({ structure: '合集版…' }), false, '只有合集版')
  assert.equal(detectTemplateMode({ structure: '' }), false)
  assert.equal(detectTemplateMode({}), false)
  assert.equal(detectTemplateMode(null), false)
})

test('T10 countMaterialImages：主图+merges 图计数，video 不计，无图 0', () => {
  assert.equal(countMaterialImages({ media: { src: 'media-desk/files/a.png' }, merges: [{ media: { src: 'media-desk/files/b.jpg' } }, { media: { src: 'media-desk/files/c.webp' } }] }), 3)
  assert.equal(countMaterialImages({ media: { src: 'media-desk/files/v.mp4' }, merges: [{ media: { src: 'media-desk/files/a.png' } }] }), 1, 'video 扩展名不计')
  assert.equal(countMaterialImages({ media: { src: 'media-desk/assets/a.png' } }), 0, '非 files/ 目录不计')
  assert.equal(countMaterialImages({ media: { src: 'https://example.com/a.png' } }), 0, '外链不计')
  assert.equal(countMaterialImages({}), 0)
  assert.equal(countMaterialImages(null), 0)
})

test('T10 guessMode：2 图 single、3 图 collection、0 图 single', () => {
  const two = { media: { src: 'media-desk/files/a.png' }, merges: [{ media: { src: 'media-desk/files/b.jpg' } }] }
  const three = { media: { src: 'media-desk/files/a.png' }, merges: [{ media: { src: 'media-desk/files/b.jpg' } }, { media: { src: 'media-desk/files/c.png' } }] }
  assert.equal(guessMode(two), 'single')
  assert.equal(guessMode(three), 'collection')
  assert.equal(guessMode({}), 'single')
})

test('T10 planPrompts 模板+规则：mode 判定与逐镜语义注入，数量约束不进 mode 段', () => {
  const state = t10State({ shotRule: T10_RULE })
  const item = { ...state.items[0], media: { src: 'media-desk/files/main.png' }, merges: [{ media: { src: 'media-desk/files/ut.jpg' } }] }
  const { system } = planPrompts(state, item, { imageCount: 2, shotCount: 6 })
  assert.match(system, /【mode 判定】/, 'mode 判定段注入')
  assert.match(system, /图片共 2 张/, '素材图片数给到模型')
  assert.match(system, /"mode":"single"/)
  assert.match(system, /「实拍」——酒款实拍/, 'single 分镜定义展开')
  assert.match(system, /「UT评分」——Untappd/, 'UT 分镜定义展开')
  assert.match(system, /\{title\}=条目标题/, '占位符语义说明')
  assert.match(system, /首镜「合照」/, 'collection 首镜')
  assert.match(system, /N 由素材里的酒款数决定/, 'collection N 说明')
  assert.doesNotMatch(system, /shots 正好 6 个/, '规则模式下数字约束移除（真模型实测会认 schema 句无视覆盖指令）')
  assert.match(system, /shots 的数量与顺序按下面的【分镜规则】给/, '数量语义改由规则段承接')
  assert.match(system, /照【分镜规则】里的名字原样填/, 'shot 字段说明改按规则名，避免景别枚举带跑')
  // 启发式提示：≥3 图时追加 collection 提示
  const item3 = { ...item, merges: [...item.merges, { media: { src: 'media-desk/files/c.png' } }] }
  assert.match(planPrompts(state, item3, { imageCount: 2, shotCount: 6 }).system, /按数量启发式可能是多酒合集/)
})

test('T10 planPrompts ruleMode 标记：规则模式透传 true，无规则 false（补齐逻辑凭它跳过）', () => {
  const ruleState = t10State({ shotRule: T10_RULE })
  assert.equal(planPrompts(ruleState, ruleOnlyItem(), { imageCount: 2, shotCount: 6 }).ruleMode, true)
  const plain = seed()
  assert.equal(planPrompts(plain, plain.items[0], { imageCount: 2, shotCount: 6 }).ruleMode, false)
})

test('T10 Producer 规则模式：模型守规则只给 2 镜时，不用 fallback 补到 shotCount', async () => {
  const prompts = []
  const rulePlan = JSON.stringify({ title: 'T', mode: 'single', cover: 'c', images: [], shots: [{ shot: '实拍', visual: '酒瓶', prompt: 'bottle' }, { shot: 'UT评分', visual: '页面', prompt: 'ut page' }] })
  const callText = async ({ system }) => {
    prompts.push(system)
    if (system.includes('策划案')) return { text: rulePlan, model: 'd' }
    return { text: '# T\n正文', model: 'd' }
  }
  const state = t10State({ shotRule: T10_RULE })
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-t10-'))
  try {
    const store = new Store(dir)
    await store.read()
    // 把 t10State 的 048 条目搬进这个 store，风格激活由 planPrompts 消费 snapshot 决定（这里直接注入）
    store.state = state
    const settings = new Settings(dir)
    await settings.update({ imageCount: 1, shotCount: 6 })
    const producer = new Producer({ store, settings, callText, generate: async () => ({ buffer: PNG, ext: '.png' }), ready: () => false })
    await producer.start(state.items[0].id, { withImages: false })
    await waitDone(producer, state.items[0].id)
    const saved = (await store.read()).items.find(i => i.id === state.items[0].id)
    assert.equal(saved.production.shots.length, 2, '守规则的 2 镜不被补齐')
    assert.deepEqual(saved.production.shots.map(s => s.shot), ['实拍', 'UT评分'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('成稿并发：同一篇同时点两次只跑一条线，每张图只画一遍', async () => {
  let draws = 0
  const callText = async ({ system }) => {
    if (isPlan(system)) return { text: PLAN, model: 'deepseek' }
    return { text: '# 标题\n\n## 第一节\n正文', model: 'deepseek' }
  }
  const generate = async () => {
    draws += 1
    await new Promise(r => setTimeout(r, 5))
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    // 不 await：两个请求同时到达
    const [a, b] = await Promise.all([producer.start('seed_2'), producer.start('seed_2')])
    assert.equal([a, b].filter(Boolean).length, 1, '只该有一次真的开始')
    await waitDone(producer, 'seed_2')
    // 1 张封面 + 1 张配图 + 2 格分镜
    assert.equal(draws, 4)
    const p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.status, 'done')
    assert.ok(p.shots.every(s => s.status === 'done'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('T10 planPrompts 模板无规则：只加 mode 判定；无模板无规则：与现状完全一致（回归）', () => {
  const item = state1Item()
  // 模板标记但 shotRule 坏 JSON：回落通用分镜行为，mode 判定仍在
  const badState = t10State({ shotRule: '{oops' })
  const badSystem = planPrompts(badState, { ...badState.items[0], media: { src: 'media-desk/files/a.png' } }, { imageCount: 2, shotCount: 6 }).system
  assert.match(badSystem, /【mode 判定】/)
  assert.doesNotMatch(badSystem, /【分镜规则】/, '坏 JSON 无分镜规则段')

  // 回归：无模板标记的普通风格 → 输出与 T10 之前一致
  const plain = seed()
  const plainItem = plain.items[0]
  const before = planPrompts(plain, plainItem, { imageCount: 2, shotCount: 6 }).system
  assert.doesNotMatch(before, /【mode 判定】/)
  assert.doesNotMatch(before, /【分镜规则】/)
  assert.match(before, /shots 正好 6 个/)
  // seed 状态没有任何 activeStyle，output 不含 T10 段
  assert.equal(parseShotRule(null), null)
  // 带 shotRule 但无模板标记：规则照样生效（两特性独立）
  const ruleOnly = t10State({ structure: '普通的组织方式', shotRule: T10_RULE })
  const ruleOnlySystem = planPrompts(ruleOnly, ruleOnlyItem(), { imageCount: 2, shotCount: 6 }).system
  assert.match(ruleOnlySystem, /【分镜规则】/)
  assert.match(ruleOnlySystem, /【mode 判定】/)
})

function state1Item() { return seed().items[0] }
function ruleOnlyItem() { return seed().items[0] }

test('T10 articlePrompts 模板模式：<template> 注入、通用 layout 让位、outline 跳过', () => {
  const state = t10State({ shotRule: T10_RULE })
  const plan = { title: '标题T', mode: 'collection', outline: ['小标题一', '小标题二'], facts: ['事实'] }
  const { system } = articlePrompts(state, state.items[0], '', plan)
  assert.match(system, /<template>[\s\S]*单酒版[\s\S]*<\/template>/, '模板骨架注入')
  assert.match(system, /排版规则全部作废/, '模板布局指令')
  assert.match(system, /本篇是多酒合集/, 'mode 分支句')
  assert.match(system, /一款酒都不能漏、不能把两款并进一段/, '合集编号段逐酒约束')
  assert.match(system, /几款酒就几个名次/, '合集排名数量约束')
  // drinkCount 注入：编号段与排名数量绑定具体酒款数
  const withCount = articlePrompts(state, state.items[0], '', { ...plan, drinkCount: 3 }).system
  assert.match(withCount, /素材里共 3 款酒/, 'drinkCount 注入合集指令')
  assert.doesNotMatch(system, /「## 小标题一」/, 'outline 小标题不注入')
  assert.doesNotMatch(system, /3 到 5 个「## 小标题」/, '通用 layout 不注入')
  assert.match(system, /标题已经定好：「标题T」/, 'plan.title 仍注入')
  assert.match(system, /优先级高于一切写法参考/, 'FIDELITY 排位句')
  // single 分支句
  const single = articlePrompts(state, state.items[0], '', { ...plan, mode: 'single' }).system
  assert.match(single, /本篇是单酒测评/)
  // mode 缺省 → 走 single 文案
  assert.match(articlePrompts(state, state.items[0], '', { title: 'T' }).system, /本篇是单酒测评/)
})

test('T10 articlePrompts 非模板：现状一致（回归，含 outline 注入）', () => {
  const plain = seed()
  const plan = { title: 'T', outline: ['甲', '乙'], facts: ['f'] }
  const { system } = articlePrompts(plain, plain.items[0], '', plan)
  assert.doesNotMatch(system, /<template>/)
  assert.doesNotMatch(system, /排版规则全部作废/)
  assert.match(system, /「## 甲」/, 'outline 照常注入')
  assert.match(system, /3 到 5 个「## 小标题」/, '通用 layout 照常')
  assert.doesNotMatch(system, /优先级高于一切写法参考/)
  // 模板标记但未激活风格（activeStyle null）→ 非模板
  const tplState = seed()
  tplState.styles.push({ id: 'st_tpl', name: '模板卡', structure: T10_STRUCTURE })
  assert.equal(articlePrompts(tplState, tplState.items[0], '', plan).system.match(/<template>/), null, '未激活不触发')
})

test('T10 STYLE_FIELDS：update_style 带 shotRule 落库读回', () => {
  const state = seed()
  const { receipts } = applyOps(state, [{ op: 'add_style', name: '卡', shotRule: T10_RULE }])
  const id = receipts[0].target
  assert.equal(state.styles.find(s => s.id === id).shotRule, T10_RULE, 'add_style 落库')
  applyOps(state, [{ op: 'update_style', id, shotRule: '{"single":{"shots":[]}}' }])
  assert.equal(state.styles.find(s => s.id === id).shotRule, '{"single":{"shots":[]}}', 'update_style 覆盖')
})

test('成稿并发：找不到灵感时把位置还回去，之后还能正常开始', async () => {
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'deepseek' } : { text: '# 标题\n\n正文', model: 'deepseek' })
  const { dir, producer } = await producerFixture({ callText, generate: async () => ({ buffer: PNG, ext: '.png' }) })
  try {
    await assert.rejects(() => producer.start('不存在'), /找不到这条灵感/)
    assert.equal(producer.isRunning('不存在'), false)
    assert.equal(await producer.start('seed_2'), true)
    await waitDone(producer, 'seed_2')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('成稿并发：重新成稿后，上一轮迟到的落盘不会盖住新稿', async () => {
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'deepseek' } : { text: '# 标题\n\n## 第一节\n正文', model: 'deepseek' })
  // 第一轮故意慢，好让第二轮插进来
  let slow = true
  const generate = async () => {
    if (slow) await new Promise(r => setTimeout(r, 30))
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    await producer.start('seed_2')
    // 等策划案落盘、图片开始画，再取消并开新一轮
    for (let i = 0; i < 40 && !producer.isRunning('seed_2'); i += 1) await new Promise(r => setTimeout(r, 5))
    await producer.cancel('seed_2')
    await waitDone(producer, 'seed_2')
    slow = false
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    const p = (await store.read()).items.find(i => i.id === 'seed_2').production
    assert.equal(p.status, 'done')
    // 新一轮的图都齐全，旧一轮即使迟到也不该把状态改回 running/pending
    assert.ok(p.cover.status === 'done')
    assert.ok(p.shots.every(s => s.status === 'done'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('单张重画：能取消，成稿期间重复点不会重复画', async () => {
  let draws = 0
  let release = null
  const callText = async ({ system }) => (isPlan(system) ? { text: PLAN, model: 'deepseek' } : { text: '# 标题\n\n## 第一节\n正文', model: 'deepseek' })
  const generate = async (_image, _prompt, { signal } = {}) => {
    draws += 1
    if (draws <= 4) return { buffer: PNG, ext: '.png' }
    await new Promise((resolve, reject) => {
      release = resolve
      signal?.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
    })
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, store, producer } = await producerFixture({ callText, generate })
  try {
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    const before = draws
    // 成稿跑完后单张重画：先起一张，再点一次应该被挡住
    const first = producer.regenerate('seed_2', 'cover')
    const second = producer.regenerate('seed_2', 'cover')
    await Promise.all([first, second])
    for (let i = 0; i < 100 && !release; i++) await new Promise(r => setTimeout(r, 5))
    assert.ok(release)
    await producer.cancel('seed_2')
    release()
    await new Promise(r => setTimeout(r, 20))
    assert.equal(draws, before + 1, '同一张同时只该画一次')
    assert.equal(producer.anyAssetActive('seed_2'), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
test('Store：写盘失败时内存态退回原样，撤销栈里不留半成品', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const store = new Store(dir)
    const before = (await store.read()).items.length
    // 让 persist 失败：把临时文件的位置占成一个目录
    const { mkdir } = await import('node:fs/promises')
    const blocker = join(dir, `state.json.${process.pid}.tmp`)
    await mkdir(blocker, { recursive: true })
    await assert.rejects(() => store.mutate('加一条', (s) => { applyOps(s, [{ op: 'add_item', title: '写到一半' }]); return s }))
    await rm(blocker, { recursive: true, force: true })
    // 内存态和磁盘都没被污染
    assert.equal((await store.read()).items.length, before)
    assert.equal((await store.read()).items.some(i => i.title === '写到一半'), false)
    // 撤销栈里也没有这一步
    assert.equal(await store.undoLast(), null)
    // 之后的写入照常
    await store.mutate('再加一条', (s) => { applyOps(s, [{ op: 'add_item', title: '正常的' }]); return s })
    assert.equal((await store.read()).items[0].title, '正常的')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Store：state.json 坏了不卡死，自动从上一份快照恢复并留下坏文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const store = new Store(dir)
    await store.read()
    await store.mutate('加一条', (s) => { applyOps(s, [{ op: 'add_item', title: '恢复后应该在' }]); return s })
    const { readFile, writeFile, readdir } = await import('node:fs/promises')
    await store.mutate('另一条', s => applyOps(s, [{ op: 'add_item', title: '最新' }]))
    // 磁盘上现在有一份 state.json 和一份 .bak（上一次写入前的）
    await writeFile(join(dir, 'state.json'), '{"items": [坏掉的')
    const fresh = new Store(dir)
    const state = await fresh.read()
    // 能读，不清空：从 .bak 里捡回了上一份能读的状态
    assert.ok(Array.isArray(state.items) && state.items.length > 0, '应该从快照恢复出一份能用的状态')
    assert.equal(state.items[0].title, '恢复后应该在')
    assert.equal(JSON.parse(await readFile(join(dir, 'state.json.bak'), 'utf8')).items[0].title, '恢复后应该在')
    // 坏文件留了现场
    const files = await readdir(dir)
    assert.ok(files.some(name => name.startsWith('state.json.corrupt-')), '坏文件应该留档')
    // 读完之后文件是好的，再开一个新 Store 也读得动
    JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
    assert.ok((await new Store(dir).read()).items.length > 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Store：第一次启动就没有 state.json 时会新建一份示例', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const store = new Store(dir)
    const state = await store.read()
    assert.ok(state.items.length > 0)
    JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('Store：坏文件且没有快照时，也照样能打开工作台', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const { rm: remove } = await import('node:fs/promises')
    await remove(join(dir, 'state.json'), { force: true })
    await remove(join(dir, 'state.json.bak'), { force: true })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(dir, 'state.json'), '不是 JSON')
    const state = await new Store(dir).read()
    assert.ok(state.items.length > 0, '应该给一份全新的示例状态，而不是抛错')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
test('抓取失败给的是 4xx，不是 500：链接打不开不等于工作台坏了', async () => {
  const cases = [
    ['ftp://example.com/a', /只支持 http/],
    ['http://127.0.0.1/x', /本机|内网/],
    ['http://localhost/x', /本机/],
  ]
  for (const [url, pattern] of cases) {
    await assert.rejects(assertPublicUrl(url), (err) => {
      assert.match(err.message, pattern)
      assert.equal(err.status, 400, url + ' 应该是 400')
      return true
    })
  }
  // 对方页面返回 404：说人话，也是 400
  await assert.rejects(
    harvestText('https://93.184.216.34/a', async () => new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } })),
    (err) => { assert.match(err.message, /404/); assert.equal(err.status, 400); return true },
  )
  // 链接过去不是网页（比如图片）：同样 400
  await assert.rejects(
    harvestText('https://93.184.216.34/a', async () => new Response('img', { headers: { 'content-type': 'image/png' } })),
    (err) => { assert.match(err.message, /不是网页/); assert.equal(err.status, 400); return true },
  )
})
test('改稿回执跟着体裁走：文章说文章，脚本说脚本', () => {
  const production = { format: 'article', title: 'T', article: '第一段。第二段。' }
  const a = applyRevision(production, { article: '全新的正文。' })
  assert.ok(a.receipts.includes('重写了文章'), a.receipts.join('|'))
  assert.ok(!a.receipts.includes('重写了脚本'))
  // 每一次都用一份新的成稿：applyRevision 是就地修改的
  const fresh = () => ({ format: 'article', title: 'T', article: '第一段。第二段。' })
  const b = applyRevision(fresh(), { edits: [{ find: '第一段', replace: '开头' }] })
  assert.ok(b.receipts.includes('改了文章的 1 处'), b.receipts.join('|'))
  const c = applyRevision(fresh(), { edits: [{ find: '不存在', replace: 'x' }] })
  assert.match(c.errors[0], /文章里没找到/)
  // 脚本体裁保持原来的说法
  const script = { format: 'script', title: 'T', article: '第一句。' }
  assert.ok(applyRevision(script, { article: '新的一句。' }).receipts.includes('重写了脚本'))
  // 没写体裁的老数据按脚本处理
  assert.ok(applyRevision({ title: 'T', article: '旧' }, { article: '新' }).receipts.includes('重写了脚本'))
})
test('设置文件坏了不至于连累工作台：按默认值继续，并留下现场', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-set-'))
  try {
    const { writeFile, readdir } = await import('node:fs/promises')
    const settings = new Settings(dir)
    await settings.update({ imageCount: 3 })
    await writeFile(join(dir, 'settings.json'), '{坏掉的')
    const fresh = new Settings(dir)
    const value = await fresh.read()
    assert.equal(value.imageCount, 2, '坏文件按默认值来')
    assert.equal(value.image.apiKey, '')
    const files = await readdir(dir)
    assert.ok(files.some(name => name.startsWith('settings.json.corrupt-')), '坏文件应该留档')
    // 之后还能正常保存
    await fresh.update({ imageCount: 4 })
    assert.equal((await new Settings(dir).read()).imageCount, 4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
test('英文词典：同一个中文原文不会在两个文件里给出不同译法（否则谁在后面谁生效，静默走样）', async () => {
  const { CORE } = await import('../client/en/core.js')
  const { PAGES } = await import('../client/en/pages.js')
  const { STUDIO } = await import('../client/en/studio.js')
  const owner = new Map()
  const clashes = []
  for (const [name, table] of Object.entries({ CORE, PAGES, STUDIO })) {
    for (const [key, value] of Object.entries(table)) {
      const seen = owner.get(key)
      if (seen && seen.value !== value) clashes.push(`${key}：${seen.table} 是 ${seen.value}，${name} 是 ${value}`)
      else if (!seen) owner.set(key, { table: name, value })
    }
  }
  assert.deepEqual(clashes, [], '同一个 key 有两种译法')
})

test('英文词典：新加的界面文字都有译文', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { EN } = await import('../src/en.js')
  const { CORE } = await import('../client/en/core.js')
  const { PAGES } = await import('../client/en/pages.js')
  const { STUDIO } = await import('../client/en/studio.js')
  const { ACCOUNTS } = await import('../client/en/accounts.js')
  const client = new Set([...Object.keys(ACCOUNTS), ...Object.keys(CORE), ...Object.keys(PAGES), ...Object.keys(STUDIO)])
  // 界面上成句的中文，至少要能查到译文（纯符号和单字标签放行）
  const missing = []
  for (const file of ['client/index.jsx', 'client/chat.jsx', 'client/canvas.jsx', 'client/content.jsx', 'client/schedule.jsx', 'client/insights.jsx', 'client/style.jsx', 'client/studio.jsx', 'client/ui.jsx']) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
    // 多行文案在源码里是真实换行，对照表里写的是 \n 转义，比较前先统一
    for (const raw of source.matchAll(/\bt\('([^']{2,})'/g)) {
      const key = raw[1].replace(/\\n/g, '\n')
      if (!/[\u4e00-\u9fff]/.test(key)) continue
      if (!client.has(key)) missing.push(`${file}: ${key}`)
    }
  }
  assert.deepEqual(missing, [], '这些界面文字没有英文译文')
  assert.ok(Object.keys(EN).length > 150)
})

test('sendFile: 读文件中途出错不会让进程崩溃，响应被销毁', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'md-send-'))
  try {
    // 目录名带 .png：stat 成功，但 createReadStream 读取时抛 EISDIR。
    const file = join(dir, 'broken.png')
    await mkdir(file)
    const headers = {}
    const res = new Writable({ write(_c, _e, cb) { cb() } })
    res.setHeader = (k, v) => { headers[k] = v }
    const closed = new Promise((resolve) => res.once('close', resolve))
    await sendFile({ headers: {}, method: 'GET' }, res, file)
    await closed
    assert.equal(res.destroyed, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('1214 显示官方版本，调用沿用滚动 ID，第三方路由不改名', async () => {
  const { modelLabel, callModel, setAssistantModel } = await import('../src/ai.js')
  assert.match(modelLabel('deepseek-account', 'deepseek-flash'), /1214/)
  assert.equal(modelLabel('custom', 'deepseek-flash', 'Pinned'), 'Pinned')
  const route = { provider: 'deepseek-official', model: 'deepseek-flash' }
  const llm = {
    async prepareCall(config) {
      assert.deepEqual(config, { ...route, maxTokens: 4000 })
      return { config, async *stream(req) {
        assert.equal(req.model, 'deepseek-flash')
        yield { type: 'text-delta', text: 'ok' }
      } }
    },
  }
  const ctx = { get: key => key === 'llm' ? llm : { currentSelection: () => route } }
  try {
    for (const choice of [null, route]) {
      setAssistantModel(choice)
      const result = await callModel(ctx, { system: 'test', user: 'test' })
      assert.match(result.model, /1214/)
      assert.equal(result.text, 'ok')
    }
  } finally { setAssistantModel(null) }
})

test('子灵感按行保存，平台副本继承素材但不覆盖成稿、排期或导出目录', () => {
  const state = seed()
  const item = state.items[0]
  const subIdeas = '轻音乐\n淡出'
  item.production = { article: '原稿', savedPath: '/original' }
  const { errors } = applyOps(state, [
    { op: 'update_item', id: item.id, subIdeas, platform: '小红书' },
    { op: 'platform_copy', id: item.id, platform: 'YouTube' },
  ])
  assert.deepEqual(errors, [])
  const copy = state.items[0]
  assert.notEqual(copy.id, item.id)
  assert.equal(copy.subIdeas, subIdeas)
  assert.equal(copy.production, undefined)
  assert.equal(copy.scheduledAt, undefined)
  assert.equal(item.production.article, '原稿')
  for (const p of [planPrompts(state, copy, {}), articlePrompts(state, copy, '')]) {
    assert.match(p.user, /YouTube/)
    assert.match(p.user, /淡出/)
  }
  applyOps(state, [{ op: 'update_item', id: copy.id, subIdeas: '' }])
  assert.equal(copy.subIdeas, '')
  assert.equal(item.subIdeas, subIdeas)
  assert.equal(applyOps(state, [{ op: 'platform_copy', id: item.id, platform: 'x_invalid' }]).errors.length, 1)
})

test('慢速生图：设置持久化并限制范围，排队时遵守单篇并发上限', async () => {
  let current = 0, peak = 0, draws = 0
  const callText = async ({ system }) => ({ text: isPlan(system) ? PLAN : '文章', model: 'test' })
  const generate = async () => {
    draws++
    peak = Math.max(peak, ++current)
    await new Promise(r => setTimeout(r, 5))
    current--
    return { buffer: PNG, ext: '.png' }
  }
  const { dir, settings, producer } = await producerFixture({ callText, generate })
  try {
    assert.equal((await settings.read()).image.timeoutSeconds, 300)
    await settings.update({ image: { concurrency: 0, timeoutSeconds: 9999 } })
    const { image } = await new Settings(dir).read()
    assert.equal(image.concurrency, 1)
    assert.equal(image.timeoutSeconds, 3600)
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    assert.equal(peak, 1)
    assert.equal(draws, 4)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('慢速生图：超时不重复提交', async () => {
  for (const error of [new DOMException('timeout', 'TimeoutError'), new TypeError('fetch', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })]) {
    let count = 0
    await assert.rejects(generateImage({ baseUrl: 'http://localhost', timeoutSeconds: 900 }, 'test', {
      fetchImpl: async () => { count++; throw error },
    }), /超时/)
    assert.equal(count, 1)
  }
})

test('自带图片：跨成稿保留、不触发生图、可导出、替换和移除', async () => {
  const { setOriginal } = await import('../src/produce.js')
  const { saveProduction } = await import('../src/export.js')
  const { dir, store, producer, settings } = await producerFixture({
    callText: async ({ system }) => ({ text: isPlan(system) ? PLAN : '# 稿件\n正文', model: 'model' }),
    generate: async () => { throw new Error('不应重画用户图片') },
  })
  let calls = 0
  producer.generate = async () => { calls++; return { buffer: PNG, ext: '.png' } }
  const get = s => s.items.find(row => row.id === 'seed_2')
  const original = 'media-desk/files/u_first.png'
  try {
    await writeFile(join(store.filesDir, 'u_first.png'), PNG)
    await store.mutate('选择图片', s => {
      for (const target of ['cover', 'image:0', 'image:2', 'shot:1']) setOriginal(get(s), target, original)
    })
    await producer.start('seed_2')
    await waitDone(producer, 'seed_2')
    assert.equal(calls, 2) // 只画第 2 张配图与第 1 镜
    const item = get(await store.read())
    assert.equal(item.production.images[2].src, original)
    assert.equal(item.production.shots[1].src, original)
    assert.equal(item.production.cover.original, true)
    assert.deepEqual(applyRevision(item.production, { cover: {prompt:'new'}, images:[{ no: 1, prompt:'new'}], shots:[{ no: 2, prompt:'new'}] }).targets, [])
    await assert.rejects(producer.regenerate(item.id, 'cover'), /自带图片/)
    await settings.update({ imageCount: 0, shotCount: 0 })
    await producer.start(item.id, { withImages: false })
    await waitDone(producer, item.id)
    const fresh = get(await new Store(dir).read())
    assert.equal(fresh.production.images[2].src, original)
    assert.equal(fresh.production.shots[1].src, original)
    assert.equal(calls, 2)
    const saved = await saveProduction(fresh.production, { filesDir: store.filesDir, exportDir: join(dir, 'out') })
    for (const name of ['封面原图.png','配图1.png','配图3.png','分镜02.png']) assert.deepEqual(await readFile(join(saved.path, name)), PNG)
    setOriginal(fresh, 'cover', 'media-desk/files/u_other.jpg')
    assert.equal(fresh.production.cover.src, 'media-desk/files/u_other.jpg')
    setOriginal(fresh, 'cover', null)
    assert.equal(fresh.production.cover.src, undefined)
    assert.equal(fresh.originals.cover, undefined)
    assert.throws(() => setOriginal(fresh, 'image:4', original), /位置/)
    assert.throws(() => setOriginal(fresh, 'cover', '../other.png'), /文件类型/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('Windows：含空格和中文的相对 .cmd 转发、保留文件名与主目录路径', async () => {
  const { resolveMonidEntry } = await import('../src/monid.js')
  const { saveProduction, resolveExportDir } = await import('../src/export.js')
  const dir = await mkdtemp(join(tmpdir(), 'media desk '))
  try {
    const bin = join(dir, '中文 包')
    const pkg = join(bin, 'node_modules', '@monid-ai', 'cli', 'dist')
    await mkdir(pkg, { recursive: true })
    await writeFile(join(pkg, 'index.js'), '')
    await writeFile(join(bin,'monid.cmd'), '')
    const shim = join(dir,'monid.cmd')
    for (const prefix of ['%~dp0','%dp0%']) {
      await writeFile(shim, 'call "' + prefix + '中文 包\\monid.cmd" %*')
      assert.equal(await resolveMonidEntry(shim), join(pkg,'index.js'))
    }
    assert.equal(resolveExportDir('~\\写作'), resolveExportDir('~/写作'))
    const out = await saveProduction({ title: 'CON', article: 'text' }, {filesDir: dir, exportDir: dir})
    assert.ok(out.path.startsWith(join(dir, '_CON--')))
  } finally { await rm(dir, { recursive: true, force: true }) }
})
