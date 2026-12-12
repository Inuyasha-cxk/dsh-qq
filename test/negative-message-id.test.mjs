import { test } from 'node:test'
import assert from 'node:assert/strict'

import { sentIdOf, rememberSentId } from '../src/utils.js'

/**
 * 2026-12-12：qq_mface 报「没发出去」，可用户那边明明收到了图。
 *
 * 病根：拿 `sentId > 0` 当成功判据。QQ 的 message_id 是 int32，会溢出成负数——
 * 同一个账号连着发，第二条起就是负的。实测（NapCat，ws 直连）：
 *
 *   #1 message_id=217576539   #2 message_id=-664014096   #3 message_id=-1536063450
 *
 * 于是「已经发出去的图」被判成失败，工具回执写「收藏的图片发不出去：/path/xxx」，
 * 模型以为没发成功，可能重发、可能跟人说「发不出去」，全是被自己骗的。
 *
 * 这不只影响发图：qq_mface 的图片/商城/CDN 三条路、qq_send、qq_reply、
 * 自动回复（index.js）都用了同一个判据，全都可能误报；qq_recall / qq_react /
 * qq_images / qq_voice 因为「id <= 0 就 throw」，负 id 时根本用不了。
 *
 * 定下来的做法：**只区分「有没有 id」，不判正负**。
 *   - sentIdOf：拿到有限数字就返回它（负数照收），没有就返回 null
 *   - rememberSentId：负数也记到 record.lastSentMessageId（撤回要用）
 *   - 工具里拿 id 的地方判 `=== 0` 而不是 `<= 0`
 */

test('负数 message_id 也当成功：这是 NapCat 的真实回执', () => {
  // 实测抓到的三条
  assert.equal(sentIdOf({ status: 'ok', retcode: 0, data: { message_id: 217576539 } }), 217576539)
  assert.equal(sentIdOf({ status: 'ok', retcode: 0, data: { message_id: -664014096 } }), -664014096)
  assert.equal(sentIdOf({ status: 'ok', retcode: 0, data: { message_id: -1536063450 } }), -1536063450)
})

test('已经剥过一层 data 的回执也认', () => {
  assert.equal(sentIdOf({ message_id: -1 }), -1)
  assert.equal(sentIdOf({ message_id: 0 }), 0)
})

test('没有 id 才是 null（不是 0：0 说明 OneBot 明确回了个 0）', () => {
  assert.equal(sentIdOf({}), null)
  assert.equal(sentIdOf(undefined), null)
  assert.equal(sentIdOf(null), null)
  assert.equal(sentIdOf({ data: {} }), null)
  assert.equal(sentIdOf({ message_id: null }), null)
  assert.equal(sentIdOf({ message_id: '' }), null)
  assert.equal(sentIdOf({ message_id: 'abc' }), null)
})

test('字符串数字也认（有些协议端把 int64 序列化成字符串）', () => {
  assert.equal(sentIdOf({ message_id: '-664014096' }), -664014096)
  assert.equal(sentIdOf({ message_id: '217576539' }), 217576539)
})

test('rememberSentId 负数照样记，撤回工具要用', () => {
  const record = {}
  rememberSentId(record, -664014096)
  assert.equal(record.lastSentMessageId, -664014096)
  rememberSentId(record, 0)
  assert.equal(record.lastSentMessageId, 0)
  rememberSentId(record, null)
  assert.equal(record.lastSentMessageId, 0, 'null 不该把已有的 id 冲掉')
  rememberSentId(record, 'abc')
  assert.equal(record.lastSentMessageId, 0, '垃圾值不该写进去')
})

test('成功判据：只要不是 null 就该报成功', () => {
  // 这就是 qq_mface 里那一行 if 的语义复刻：原来写 sentId > 0，负数会掉进失败分支
  const cases = [
    { data: { message_id: 217576539 }, expectOk: true },
    { data: { message_id: -664014096 }, expectOk: true },
    { data: { message_id: -1536063450 }, expectOk: true },
    { data: {}, expectOk: false },
  ]
  for (const c of cases) {
    const sentId = sentIdOf(c)
    assert.equal(sentId !== null, c.expectOk, `${JSON.stringify(c)} 应判 ${c.expectOk ? '成功' : '失败'}`)
  }
})
