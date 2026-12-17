import { test } from 'node:test'
import assert from 'node:assert/strict'
import { composeLink, postText, replyId } from '../client/xdesk.js'
import { applyOps } from '../src/ops.js'

test('X 候选须审核，链接只指向 X，并保留正文、回复目标与发布状态', () => {
  const state = { items: [], accounts: [{ id: 'x', platform: 'X' }] }
  const target = 'https://x.com/writer/status/1234567890123456789?s=1'
  const result = applyOps(state, [{ op:'add_item', creationFormat:'article', body:'测试 & 链接', platform:'X', tags:['X-reply'], url:target }], {accountId:'x'})
  assert.deepEqual(result.errors, [])
  const row = state.items[0]
  assert.equal(row.creationFormat, 'article')
  assert.equal(row.drafts.article.text, row.body)
  assert.equal(composeLink(row), null)
  applyOps(state, [{ op:'set_status', id:row.id, status:'ready' }], { accountId:'x' })
  const link = new URL(composeLink(row))
  assert.equal(link.origin, 'https://x.com')
  assert.equal(link.searchParams.get('in_reply_to'), '1234567890123456789')
  assert.equal(link.searchParams.get('text'), postText(row))
  assert.equal(row.status, 'ready')
  assert.equal(replyId('https://x.com.example.com/w/status/1'), null)
  assert.equal(composeLink({ ...row, url:'javascript:test' }), null)
  assert.equal(composeLink({ ...row, status:'published' }), null)
})
