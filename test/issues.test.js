// GitHub issue 回归：#3 生图网关返回相对路径，#4 会话外调用缺少会话标识。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callModel, PLUGIN_SESSION_ID } from '../src/ai.js'
import { generateImage, imageUrlCandidates } from '../src/images.js'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const GATEWAY = { baseUrl: 'http://gw.test:11435/qwenimage/v1', model: 'Qwen-Image-2.1', apiKey: 'secret-key-1234', size: '', quality: '', extra: '{"output_format":"png"}' }

test('#3 图片地址候选：保留挂载前缀，已带前缀和完整链接原样用，危险协议不要', () => {
  assert.deepEqual(imageUrlCandidates('/v1/images/x/content', GATEWAY.baseUrl), [
    'http://gw.test:11435/qwenimage/v1/images/x/content',
    'http://gw.test:11435/qwenimage/v1/v1/images/x/content',
    'http://gw.test:11435/v1/images/x/content',
  ])
  assert.deepEqual(imageUrlCandidates('/qwenimage/v1/images/x/content', GATEWAY.baseUrl), ['http://gw.test:11435/qwenimage/v1/images/x/content'])
  assert.deepEqual(imageUrlCandidates('/v1/images/x', 'https://api.example/v1'), ['https://api.example/v1/images/x'])
  assert.deepEqual(imageUrlCandidates('https://cdn.example/a.png', GATEWAY.baseUrl), ['https://cdn.example/a.png'])
  assert.deepEqual(imageUrlCandidates('javascript:alert(1)', GATEWAY.baseUrl), [])
  assert.deepEqual(imageUrlCandidates('', GATEWAY.baseUrl), [])
})

test('#3 网关返回 b64_json: null 和相对 url：跳过 404 的拼法，下到图，不重画', async () => {
  const seen = []
  const gateway = async (url, init) => {
    const href = String(url)
    seen.push([init?.method ?? 'GET', href, init?.headers?.authorization])
    if (href.endsWith('/images/generations')) return new Response(JSON.stringify({ data: [{ b64_json: null, url: '/v1/images/abc/content', file_path: '/srv/abc.png' }] }))
    if (href === 'http://gw.test:11435/qwenimage/v1/images/abc/content') return new Response(PNG)
    return new Response('not found', { status: 404 })
  }
  const result = await generateImage(GATEWAY, 'a paper boat', { fetchImpl: gateway })
  assert.equal(result.ext, '.png')
  assert.equal(seen.filter(([method]) => method === 'POST').length, 1)
  // 同源下载带上用户填的密钥
  assert.deepEqual(seen[1], ['GET', 'http://gw.test:11435/qwenimage/v1/images/abc/content', 'Bearer secret-key-1234'])
})

test('#3 地址确定拿不到时不重画，也不说成「连不上生图服务」', async () => {
  let posts = 0
  const missing = async (url) => {
    if (String(url).endsWith('/images/generations')) {
      posts += 1
      return new Response(JSON.stringify({ data: [{ b64_json: null, url: '/v1/images/abc/content' }] }))
    }
    return new Response('', { status: 404 })
  }
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: missing }), err => /下载图片失败（404）/.test(err.message) && !/连不上/.test(err.message))
  assert.equal(posts, 1)

  posts = 0
  const garbage = async () => {
    posts += 1
    return new Response(JSON.stringify({ data: [{ url: 'http://' }] }))
  }
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: garbage }), err => !/连不上/.test(err.message))
  assert.equal(posts, 1)

  const onlyPath = async () => new Response(JSON.stringify({ data: [{ b64_json: null, url: null, file_path: '/srv/abc.png' }] }))
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: onlyPath }), /本机的文件路径/)
})

test('#3 别的域名的下载地址照样拦内网', async () => {
  const internal = async (url) => (String(url).endsWith('/images/generations')
    ? new Response(JSON.stringify({ data: [{ url: 'http://127.0.0.1/x.png' }] }))
    : new Response(PNG))
  await assert.rejects(generateImage(GATEWAY, 'p', { fetchImpl: internal }), /本机|内网/)
})

test('#4 模型调用带上会话标识，供 opencode-go 这类按会话路由的网关使用', async () => {
  const requests = []
  const ctx = {
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }) }
      if (name === 'llm') {
        return {
          prepareCall: async () => ({
            config: {},
            async* stream(request) {
              requests.push(request)
              yield { type: 'text-delta', text: 'ok' }
            },
          }),
        }
      }
      return undefined
    },
  }
  await callModel(ctx, { system: 's', user: 'u' })
  await callModel(ctx, { system: 's', user: 'u' })
  await callModel(ctx, { system: 's', user: 'u', sessionId: 'custom' })
  assert.match(PLUGIN_SESSION_ID, /^dsh-media-desk-[\da-f-]{36}$/)
  assert.deepEqual(requests.map(row => row.sessionId), [PLUGIN_SESSION_ID, PLUGIN_SESSION_ID, 'custom'])
})

test('PR #5 助手模型自选：指定后优先用，清空后跟随默认；提供方和模型要一起填', async () => {
  const { modelInfo, setAssistantModel } = await import('../src/ai.js')
  const { Settings } = await import('../src/settings.js')
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const ctx = { get: name => (name === 'llm' ? {} : name === 'agentDefaultModel' ? { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) } : undefined) }
  try {
    assert.equal(modelInfo(ctx).model, 'deepseek-chat')
    setAssistantModel({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' })
    assert.deepEqual(modelInfo(ctx), { provider: 'opencode-go', model: 'deepseek-v4.1-flash', label: 'deepseek-v4.1-flash' })
    setAssistantModel({ provider: '', model: '' })
    assert.equal(modelInfo(ctx).model, 'deepseek-chat')
  } finally {
    setAssistantModel(null)
  }

  const dir = await mkdtemp(join(tmpdir(), 'media-desk-'))
  try {
    const settings = new Settings(dir)
    assert.deepEqual((await settings.read()).assistant, { provider: '', model: '', effort: '' })
    await settings.update({ assistant: { provider: ' opencode-go ', model: 'm' } })
    assert.deepEqual((await settings.read()).assistant, { provider: 'opencode-go', model: 'm', effort: '' })
    await assert.rejects(settings.update({ assistant: { provider: 'opencode-go', model: '' } }), /一起填/)
    await settings.update({ voice: 'x' })
    assert.deepEqual((await settings.read()).assistant, { provider: 'opencode-go', model: 'm', effort: '' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#16 再次保存不冲掉文件夹里手改的稿子，标题相同的两篇各存各的', async () => {
  const { saveProduction } = await import('../src/export.js')
  const { mkdtemp, readdir, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'media-desk-issue16-'))
  try {
    const options = { filesDir: join(dir, 'files'), exportDir: join(dir, 'out') }
    const first = { title: '同一个标题', article: '## 开头\n\n第一版。' }
    const saved = await saveProduction(first, options)
    // Immutable exports preserve the complete old directory, even after manual edits.
    await writeFile(join(saved.path, '脚本.md'), '我自己改的一段')
    const again = await saveProduction({ ...first, savedPath: saved.path, article: '第二版' }, options)
    const other = await saveProduction({ title: first.title, article: '另一篇' }, options)
    assert.equal(new Set([saved.path, again.path, other.path]).size, 3)
    assert.equal(await readFile(join(saved.path, '脚本.md'), 'utf8'), '我自己改的一段')
    assert.match(await readFile(join(again.path, '脚本.md'), 'utf8'), /第二版/)
    assert.match(await readFile(join(other.path, '脚本.md'), 'utf8'), /另一篇/)
    assert.deepEqual((await readdir(saved.path)).sort(), ['manifest.json', '脚本.md'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('#15 一篇内容有导入的累计数据时，手动再录的不重复计算', async () => {
  const { computeInsights, proposeRules } = await import('../src/learn.js')
  const state = {
    items: [
      { id: 'a', title: '导入的', platform: '抖音', status: 'published' },
      { id: 'b', title: '手动的', platform: '公众号', status: 'published' },
    ],
    accounts: [], skills: [],
    metrics: [
      { id: 'm1', itemId: 'a', platform: '抖音', date: '2026-11-01T04:00:00Z', views: 120, likes: 12, externalId: '抖音:1', fetchedAt: '2026-11-10T00:00:00Z' },
      { id: 'm2', itemId: 'a', platform: '抖音', date: '2026-11-05T04:00:00Z', views: 100, likes: 10 },
      // 手动数据按天录，同一篇的几条相加
      { id: 'm3', itemId: 'b', platform: '公众号', date: '2026-11-02T04:00:00Z', views: 30, likes: 1 },
      { id: 'm4', itemId: 'b', platform: '公众号', date: '2026-11-03T04:00:00Z', views: 20, likes: 2 },
      // 不关联内容的平台数据照常计入
      { id: 'm5', itemId: null, platform: '公众号', date: '2026-11-04T04:00:00Z', views: 5 },
    ],
  }
  const data = computeInsights(state)
  assert.equal(data.legacy.views, 175)
  assert.equal(data.views, 140)
  assert.deepEqual(data.top.map(row => [row.id, row.views]), [['a', 120], ['b', 20]])
  assert.deepEqual(data.platforms.map(row => [row.platform, row.views]), [['抖音', 120], ['公众号', 20]])
  assert.equal(data.daily.length, 0)
  assert.equal(data.imported, true)
  assert.equal(data.skipped, 1)
  assert.doesNotThrow(() => proposeRules(state))

  // 没有导入数据时和原来一样全部相加
  const manual = computeInsights({ ...state, metrics: state.metrics.filter(row => !row.externalId) })
  assert.equal(manual.legacy.views, 155)
  assert.equal(manual.views, 120)
  assert.equal(manual.imported, false)
  assert.equal(manual.skipped, 1)
})

test('通用生图：直接返回任务号，查询排队及临时错误后下载数组中的图片地址，只提交一次', async () => {
  const seen = []
  let polls = 0
  const fetchImpl = async (url, init) => {
    seen.push(String(url))
    if (init.method === 'POST') return Response.json({ code: 200, data: [{ task_id: 'task_123', status: 'submitted' }] })
    if (String(url).includes('/tasks/')) {
      assert.equal(String(url), GATEWAY.baseUrl + '/tasks/task_123')
      assert.equal(init.headers.authorization, 'Bearer ' + GATEWAY.apiKey)
      polls++
      if (polls === 1) return new Response('busy', { status: 503 })
      if (polls === 2) return Response.json({ data: { status: 'processing' } })
      return Response.json({ data: { status: 'completed', result: { images: [{ url: ['https://93.184.216.34/image.png'] }] } } })
    }
    assert.equal(init.headers?.authorization, undefined)
    return new Response(PNG)
  }
  const result = await generateImage(GATEWAY, 'paper boat', { fetchImpl, pollIntervalMs: 0 })
  assert.deepEqual(result.buffer, PNG)
  assert.equal(seen.filter(url => url.endsWith('/generations')).length, 1)
  assert.equal(polls, 3)
})

test('通用生图：任务报错、空结果、查询失败和非法编号都不重复提交，也不返回密钥', async () => {
  for (const id of ['failed', 'completed', 'network', '../outside']) {
    let submissions = 0
    const fetchImpl = async (url, init) => {
      if (init.method === 'POST') { submissions++; return Response.json({ task_id: id }) }
      if (id === 'network') throw new TypeError('offline')
      assert.ok(!String(url).includes('outside'))
      return Response.json({ data: { status: id, error: { message: GATEWAY.apiKey } } })
    }
    await assert.rejects(generateImage(GATEWAY, 'test', { fetchImpl, pollIntervalMs: 0 }), error => error.permanent && !error.message.includes(GATEWAY.apiKey))
    assert.equal(submissions, 1)
  }
})
