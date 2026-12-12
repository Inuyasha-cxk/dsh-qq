/**
 * 主动开口（冷场冒泡）的单元测试。
 *
 * 为什么单独一个文件：wake.js 是个纯逻辑闹钟，不依赖 NapCat 也不依赖真 Agent，
 * 用假 manager + 假 record 就能把四道闸（静默时段 / 配额 / 间隔 / 连错闭嘴）全走一遍。
 *
 * 特别盯住一条：**投递给 agent.followup 的必须是完整消息对象**，不能是裸字符串。
 * 2026-10-24 上线时就是传了字符串，QQ 上直接回一行
 * 「⚠️ Cannot read properties of undefined (reading 'kind')」——因为 DSH 内部按
 * content[0].kind 去读消息。这条断言就是那次事故的钉子。
 */

import { pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = (name) => pathToFileURL(resolve(here, '..', 'src', name)).href
const { createWake, parseQuietHours, inQuietHours } = await import(src('wake.js'))
const { proactiveRule, agoOf } = await import(src('prompts.js'))

let pass = 0
let fail = 0
function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass += 1
  else {
    fail += 1
    console.log(`✗ ${name}: 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
  }
  return ok
}

// ── 静默时段解析 ──
check('23:00-08:00', parseQuietHours('23:00-08:00'), { from: 1380, to: 480 })
check('白天区间', parseQuietHours('12:00-14:00'), { from: 720, to: 840 })
check('空字符串', parseQuietHours(''), null)
check('乱写', parseQuietHours('晚上'), null)

const lateNight = new Date(2026, 9, 24, 1, 30)
const noon = new Date(2026, 9, 24, 12, 30)
const midnight = new Date(2026, 9, 24, 23, 30)
check('凌晨算静默', inQuietHours(parseQuietHours('23:00-08:00'), lateNight), true)
check('中午不算', inQuietHours(parseQuietHours('23:00-08:00'), noon), false)
check('23:30 算', inQuietHours(parseQuietHours('23:00-08:00'), midnight), true)
check('白天区间内', inQuietHours(parseQuietHours('12:00-14:00'), noon), true)
check('null 不限制', inQuietHours(null, midnight), false)

// ── 假环境 ──
function fakeManager(records) {
  const fired = []
  const delivered = []
  return {
    fired,
    delivered,
    list: () => records,
    enqueue: (record, task) => {
      fired.push(record.label)
      return Promise.resolve(task()).catch(() => {})
    },
    /** 让 record 的 followup 把收到的参数塞进 delivered */
    capture: (record) => {
      record.agent.followup = (message) => delivered.push(message)
    },
  }
}

function fakeRecord(label, idleMs, scope = 'group') {
  return {
    sessionId: `s-${label}`,
    label,
    scope,
    peerId: '1',
    busy: 0,
    lastActive: Date.now() - idleMs,
    agent: { followup: () => {}, whenIdle: async () => {} },
  }
}

function makeConfig(over = {}) {
  return {
    proactiveEnabled: true,
    proactiveSilentMs: 20 * 60 * 1000,
    proactiveMaxPerDay: 3,
    proactiveQuietHours: '',
    ...over,
  }
}

// 1) 安静不够：不开口
{
  const r = fakeRecord('不够安静', 5 * 60 * 1000)
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig(), manager: m, logger: {} })
  w.start()
  w.tick()
  check('安静 5 分钟不开口', m.fired, [])
  w.stop()
}

// 2) 安静够久：开口一次，而且投递的是完整消息对象
{
  const r = fakeRecord('冷场群', 21 * 60 * 1000)
  const m = fakeManager([r])
  m.capture(r)
  const w = createWake({ config: makeConfig(), manager: m, logger: {} })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 10))
  check('安静 21 分钟开口一次', m.fired, ['冷场群'])
  const delivered = m.delivered[0]
  check('投递的是对象不是字符串', typeof delivered, 'object')
  check('消息带 content[0].text', typeof delivered?.content?.[0]?.text, 'string')
  check('消息里能读出「距上次对话过了」', delivered?.content?.[0]?.text?.includes('距上次对话过了'), true)
  check('消息带 source.kind', delivered?.source?.kind, 'user')
  // 紧接着再 tick：1.5 倍间隔没到，不该再发
  w.tick()
  check('刚开口过不连发', m.fired, ['冷场群'])
  w.stop()
}

// 3) 静默时段
{
  const r = fakeRecord('夜里', 60 * 60 * 1000)
  // 固定日期跑，得让 lastActive 落在同一个时间轴上（不然会和真实的 Date.now() 打架）
  r.lastActive = new Date(2026, 9, 24, 15, 0).getTime() - 60 * 60 * 1000
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveQuietHours: '23:00-08:00' }), manager: m, logger: {} })
  w.start()
  w.tick(new Date(2026, 9, 24, 2, 0))
  check('静默时段不开口', m.fired, [])
  w.tick(new Date(2026, 9, 24, 15, 0))
  await new Promise((r2) => setTimeout(r2, 10))
  check('出了静默时段才开口', m.fired, ['夜里'])
  w.stop()
}

// 4) 每天配额
{
  const r = fakeRecord('话痨', 60 * 60 * 1000)
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveMaxPerDay: 1 }), manager: m, logger: {} })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 10))
  w.tick()
  check('配额 1 次后不再开口', m.fired, ['话痨'])
  w.stop()
}

// 4b) 沉默不占额度（2026-10-26 修：原来投递时就扣，[SILENT] 也算一次）
{
  const r = fakeRecord('克制的', 60 * 60 * 1000)
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveMaxPerDay: 1 }), manager: m, logger: {} })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 10))
  w.noteProactiveSilent(r) // 她选了 [SILENT]
  // 默认冷场 20 分钟 ⇒ 两次机会至少隔 30 分钟（limit × 1.5），跳 31 分钟
  w.tick(new Date(Date.now() + 31 * 60_000))
  await new Promise((r2) => setTimeout(r2, 10))
  check('沉默不占额度，后面还能再给机会', m.fired, ['克制的', '克制的'])
  w.stop()
}

// 4c) 真发出去才算用掉一次
//    ⭐ 2026-10-26 夜修：原来用 `Date.now() + 31 分钟` 当第二个 tick，过了午夜就跨天，
//    配额按「天」记会被重置，测试在 23:30 之后跑必挂（不是插件的错，是测试自己撞了半夜）。
//    改成固定基准 14:00，跟真实时钟无关。
{
  const base = new Date(2026, 9, 26, 14, 0)
  const r = fakeRecord('说过的', 60 * 60 * 1000)
  r.lastActive = base.getTime() - 60 * 60 * 1000
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveMaxPerDay: 1 }), manager: m, logger: {} })
  w.start()
  w.tick(base)
  await new Promise((r2) => setTimeout(r2, 10))
  w.noteProactiveDelivered(r) // 真发了一句
  w.tick(new Date(base.getTime() + 31 * 60_000))
  await new Promise((r2) => setTimeout(r2, 10))
  check('说过一次后配额就满了', m.fired, ['说过的'])
  w.stop()
}

// 5) 开关关掉
{
  const r = fakeRecord('关掉的', 60 * 60 * 1000)
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveEnabled: false }), manager: m, logger: {} })
  w.start()
  w.tick()
  check('关掉就不说话', m.fired, [])
  w.stop()
}

// 6) 配额为 0 等于不主动
{
  const r = fakeRecord('零配额', 60 * 60 * 1000)
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveMaxPerDay: 0 }), manager: m, logger: {} })
  w.start()
  w.tick()
  check('配额 0 不开口', m.fired, [])
  w.stop()
}

// 6b) 负数配额 = 不限次数（2026-10-31 姐姐要的：白天每隔一段时间问一次
//     「要不要搭话，不想说就去看书」，不设上限；节奏只由安静时长和间隔管）
{
  const r = fakeRecord('不限次', 60 * 60 * 1000)
  const m = fakeManager([r])
  const w = createWake({ config: makeConfig({ proactiveMaxPerDay: -1 }), manager: m, logger: {} })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 10))
  w.noteProactiveDelivered(r) // 第一次真发出去
  w.tick(new Date(Date.now() + 31 * 60_000))
  await new Promise((r2) => setTimeout(r2, 10))
  w.noteProactiveDelivered(r) // 第二次真发出去
  w.tick(new Date(Date.now() + 62 * 60_000))
  await new Promise((r2) => setTimeout(r2, 10))
  check('负数配额不封顶', m.fired, ['不限次', '不限次', '不限次'])
  w.stop()
}

// ── 多个会话同时冷场：别一起打出去（2026-10-30 加）──
// 19:40 那一轮，三只各自 2–3 个 peer 同时冷场，同一秒 void 出去 8 个 agent 调用，
// 三只处理链一起堵死。现在改成：先收齐候选、最久的先开、一轮最多 2 个口、剩下的下一轮。
{
  const oldest = fakeRecord('最久', 90 * 60 * 1000)
  const middle = fakeRecord('次久', 60 * 60 * 1000)
  const fresh = fakeRecord('刚冷', 25 * 60 * 1000)
  const m = fakeManager([fresh, oldest, middle]) // 故意乱序，验证排序
  const w = createWake({
    config: makeConfig({ proactiveMaxPerDay: 5 }),
    manager: m,
    logger: {},
    staggerMs: 0, // 测试不真等 4–12 秒
  })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 30))
  check('一轮最多开 2 个口', m.fired.length, 2)
  check('最久没说话的先开', m.fired, ['最久', '次久'])
  // 下一轮：刚开过口的两个被 1.5 倍间隔挡住，剩下的那个补上（排队不丢）
  w.tick()
  await new Promise((r2) => setTimeout(r2, 30))
  check('剩下的下一轮补上', m.fired, ['最久', '次久', '刚冷'])
  w.stop()
}

// ── 群聊不主动（2026-11-08 姐姐定：「群聊主动发消息先关了」——
//     群里只在被叫 / 被点名时开口，私聊的冷场冒泡照旧）──
{
  const g = fakeRecord('群里的', 60 * 60 * 1000, 'group')
  const p = fakeRecord('私聊的', 60 * 60 * 1000, 'private')
  const m = fakeManager([g, p])
  const w = createWake({
    config: makeConfig({ proactiveGroupEnabled: false }),
    manager: m,
    logger: {},
    staggerMs: 0,
  })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 30))
  check('群聊不主动开口，只开口私聊', m.fired, ['私聊的'])
  w.stop()
}

// 不配这个字段时（默认）群聊照旧参与——上面第 2 段「冷场群」就是钉子
{
  const g = fakeRecord('默认群', 60 * 60 * 1000, 'group')
  const m = fakeManager([g])
  const w = createWake({ config: makeConfig(), manager: m, logger: {}, staggerMs: 0 })
  w.start()
  w.tick()
  await new Promise((r2) => setTimeout(r2, 30))
  check('不配 proactiveGroupEnabled 时群聊照旧开口', m.fired, ['默认群'])
  w.stop()
}

// ── 提示词 ──
{
  const nowG = new Date(2026, 9, 24, 20, 40)
  const groupText = proactiveRule({}, { label: '测试群', silentMin: 32, isGroup: true, now: nowG })
  check('提示词带真实间隔（不是标签+安静时长）', groupText.includes('距上次对话过了 32 分钟'), true)
  check('群聊不再带群号标签', groupText.includes('测试群'), false)
  check('提示词带时间段', groupText.includes('晚上（20:40）'), true)
  check('提示词允许不说', groupText.includes('[SILENT]'), true)
  check('提示词里落了「先发，没回当在忙」', groupText.includes('不用先猜'), true)
  check('群聊对方统称其他人', groupText.includes('其他人在忙'), true)

  const nowP = new Date(2026, 9, 24, 8, 5)
  const privateText = proactiveRule({}, { label: '私聊', silentMin: 45, isGroup: false, now: nowP })
  check('私聊措辞不同', privateText.includes('发出去没人应也很正常'), true)
  check('私聊不再有「对方有一阵子没动静」', privateText.includes('对方有一阵子没动静'), false)
  check('上午时段', privateText.includes('上午（08:05）'), true)

  // ── 双方最后发言时间：谁近谁在前 ──
  const at = (minsAgo) => nowP.getTime() - minsAgo * 60 * 1000
  const bothSelfNear = proactiveRule({}, {
    isGroup: false, silentMin: 10, gapMs: 10 * 60_000, peerAt: at(25), selfAt: at(10), now: nowP,
  })
  check('双方都有时列出两个', bothSelfNear.includes('你 10 分钟前说过话') && bothSelfNear.includes('她 25 分钟前说过话'), true)
  check('自己更近时「你」在前', bothSelfNear.indexOf('你 10 分钟前说过话') < bothSelfNear.indexOf('她 25 分钟前说过话'), true)

  const bothPeerNear = proactiveRule({}, {
    isGroup: false, silentMin: 5, gapMs: 5 * 60_000, peerAt: at(5), selfAt: at(30), now: nowP,
  })
  check('对方更近时「她」在前', bothPeerNear.indexOf('她 5 分钟前说过话') < bothPeerNear.indexOf('你 30 分钟前说过话'), true)

  const onlyPeer = proactiveRule({}, { isGroup: false, silentMin: 20, gapMs: 20 * 60_000, peerAt: at(20), now: nowP })
  check('只有对方说过话', onlyPeer.includes('她 20 分钟前说过话') && !onlyPeer.includes('你 '), true)

  const onlySelf = proactiveRule({}, { isGroup: false, silentMin: 20, gapMs: 20 * 60_000, selfAt: at(20), now: nowP })
  check('只有自己说过话', onlySelf.includes('你 20 分钟前说过话') && !onlySelf.includes('她 '), true)

  const neither = proactiveRule({}, { isGroup: false, silentMin: 20, gapMs: 20 * 60_000, now: nowP })
  check('都没有就不出括号', neither.includes('距上次对话过了 20 分钟，'), true)
  check('都没有时不含「说过话」', neither.includes('说过话'), false)

  // 群聊里对方是「其他人」
  const groupBoth = proactiveRule({}, {
    isGroup: true, silentMin: 10, gapMs: 10 * 60_000, peerAt: at(20), selfAt: at(10), now: nowP,
  })
  check('群聊用「其他人」不用「她」', groupBoth.includes('其他人 20 分钟前说过话'), true)

  // 真实间隔覆盖 silentMin（上一轮主动机会会把 silentMin 刷成很小）
  const realGap = proactiveRule({}, { isGroup: false, silentMin: 5, gapMs: 40 * 60_000, now: nowP })
  check('文案用真实间隔不用 silentMin', realGap.includes('距上次对话过了 40 分钟'), true)

  // 「仅每日首次」的精简版也要带这行事实
  const slim = proactiveRule({ proactiveFirstOnly: true }, {
    isGroup: false, silentMin: 10, gapMs: 10 * 60_000, peerAt: at(25), selfAt: at(10), now: nowP, firstToday: false,
  })
  check('精简版仍带双方发言时间', slim.includes('你 10 分钟前说过话'), true)
  check('精简版仍带「规矩说过了」', slim.includes('主动开口的规矩今天已经跟你说过了'), true)
}

// ── agoOf：四档边界 ──
{
  check('agoOf 59 秒 → 刚刚', agoOf(59_000), '刚刚')
  check('agoOf 90 秒 → 2 分钟前', agoOf(90_000), '2 分钟前')
  check('agoOf 59 分钟 → 59 分钟前', agoOf(59 * 60_000), '59 分钟前')
  check('agoOf 90 分钟 → 2 个小时前', agoOf(90 * 60_000), '2 个小时前')
  check('agoOf 23 小时 → 23 个小时前', agoOf(23 * 3600_000), '23 个小时前')
  check('agoOf 25 小时 → 1 天前', agoOf(25 * 3600_000), '1 天前')
  check('agoOf 负数 → 空串（时间戳在未来/无效时不瞎说）', agoOf(-1000), '')
  check('agoOf 非数字 → 空串', agoOf('abc'), '')
}

console.log(`\n通过 ${pass}，失败 ${fail}`)
process.exit(fail === 0 ? 0 : 1)
