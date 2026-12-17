import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { creatorSync, creatorRows, importCreatorRows } from '../src/creator-sync.js'
import { Store } from '../src/store.js'

const accounts = [{ id: 'a', platform: '快手' }, { id: 'b', platform: '快手' }]
test('后台表格：保留长 ID，按账号去重，同名作品各自更新，不把未知值记作 0', () => {
  const s = { accounts, items: [], metrics: [] }
  const rows = creatorRows('\uFEFF作品ID,标题,播放量,点赞,转发\r\n1234567890123456789,"笔记,1","1,200",0,--\n2,"笔记,1",20,1,--')
  assert.equal(importCreatorRows(s, 'a', rows).added, 2)
  assert.equal(importCreatorRows(s, 'a', rows).skipped, 2)
  assert.equal(importCreatorRows(s, 'b', rows).added, 2)
  assert.equal(s.metrics[0].views, 1200)
  assert.equal(s.metrics[0].shares, undefined)
  assert.equal(s.metrics[0].likes, 0)
  assert.equal(s.items[1].externalId, '快手:1234567890123456789')
  assert.equal(importCreatorRows(s, 'a', creatorRows('[{"id":"2","views":40}]')).updated, 1)
  assert.equal(s.items.length, 4)
  assert.equal(s.metrics.length, 5)
  for (const bad of ['ID,标题\n1,标题','[{"id":1234567890123456789,"likes":1}]','[{"id":1,"views":-1}]']) assert.throws(() => creatorRows(bad))
})
test('定时读取接口：授权仅留在本地，重复结果去重，断开后不再同步', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sync-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const store = new Store(root)
  await store.mutate('setup', s => Object.assign(s, { accounts, items: [], metrics: [] }))
  const calls = []
  const { run } = creatorSync(store, async (url, options) => {
    calls.push(options)
    return Response.json({ data: { list: [{ aweme_id: 'a1', statistics: { play_count: 34 } }] } })
  })
  const config = { accountId:'a', action:'connect', url:'https://93.184.216.34/posts', token:'private-key' }
  const result = await run(config)
  assert.equal(result.added, 1)
  assert.equal(calls[0].headers.authorization, 'Bearer private-key')
  assert.equal(calls[0].redirect, 'error')
  const saved = (await readdir(root)).find(name => name.startsWith('creator-'))
  if (process.platform !== 'win32') assert.equal((await stat(join(root, saved))).mode & 0o777, 0o600)
  assert.equal((await run({ accountId:'a', action:'sync' })).skipped, 1)
  const status = await run({ accountId:'a', action:'status' })
  assert.doesNotMatch(JSON.stringify([await store.read(), status]), /private-key/)
  await run({ accountId:'a', action:'disconnect' })
  await assert.rejects(run({ accountId:'a', action:'sync' }))
  await assert.rejects(run({ ...config, url:'https://127.0.0.1/test' }))
  assert.equal(calls.length, 2)
})
