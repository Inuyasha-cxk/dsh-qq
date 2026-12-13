/**
 * 两层提示词（prompts.js）自测。
 *
 * 核心断言：协议层在前、人设层在后、人设紧挨着 SELF_KNOWN_RULE，
 * 这样「上面那段『我是谁』」才指得清，人设也不会被前面一大坨规矩冲淡。
 *
 * 跑法：node test/prompts.test.mjs
 */
import assert from 'node:assert/strict'

import {
  buildChatPrompt,
  hasSilentMark,
  personaLeaks,
  stripSilentMark,
  SELF_KNOWN_RULE,
  ANON_RULE,
  BUILTIN_RULES,
  faceStrategyRule,
  GROUP_RULES,
  PRIVATE_RULES,
  privateRules,
} from '../src/prompts.js'

let pass = 0
let fail = 0
function t(name, fn) {
  try {
    fn()
    pass++
    console.log(`  ✓ ${name}`)
  } catch (err) {
    fail++
    console.log(`  ✗ ${name}`)
    console.log(`    ${err?.message ?? err}`)
  }
}

const PERSONA = '你是鲸鲸，一条住在深海里的鲸鱼娘。说话软糯，被夸就摇尾巴。'

console.log('两层提示词 · 顺序')
t('人设排在协议层之后', () => {
  const p = buildChatPrompt({ persona: PERSONA }, { isGroup: false })
  const iPersona = p.indexOf('鲸鱼娘')
  assert.ok(iPersona > 0)
  assert.ok(iPersona > p.indexOf(BUILTIN_RULES.slice(0, 20)))
  assert.ok(iPersona > p.indexOf('【时间】'))
  assert.ok(iPersona > p.indexOf('【脾气】'))
})

t('SELF_KNOWN_RULE 紧跟在人设后面（中间只有空行）', () => {
  const p = buildChatPrompt({ persona: PERSONA }, { isGroup: false })
  const iPersona = p.indexOf(PERSONA)
  const iSelf = p.indexOf(SELF_KNOWN_RULE)
  assert.ok(iSelf > iPersona)
  const between = p.slice(iPersona + PERSONA.length, iSelf)
  assert.ok(between.trim() === '', `人设和 SELF_KNOWN_RULE 之间不该有别的内容，实际是：${JSON.stringify(between)}`)
})

t('没配人设才用 ANON_RULE，且不出现 SELF_KNOWN_RULE', () => {
  const p = buildChatPrompt({}, { isGroup: false })
  assert.ok(p.includes(ANON_RULE))
  assert.ok(!p.includes(SELF_KNOWN_RULE))
})

// 2026-10-26 晚：人设可以交给宿主的系统提示（profile 的 personaPrefix）。
// 那时候消息里就不能再有一份——否则对话历史里又冒出「你是谁」，
// 模型会把它当成别人上一轮说过的话。
t('personaInSystem：人设在系统提示里时，消息里不再重复一份', () => {
  const p = buildChatPrompt({ persona: PERSONA, personaInSystem: true }, { isGroup: false })
  assert.ok(!p.includes(PERSONA), '人设不该再拼进消息')
  assert.ok(p.includes('系统提示里写着了'), '要留一句指代，别让它去猜自己是谁')
  assert.ok(!p.includes(ANON_RULE), '有系统级人设就不该走「没有固定名字」那条')
  assert.ok(!p.includes(SELF_KNOWN_RULE), 'SELF_KNOWN_RULE 说的是「上面那段」，这里上面没有人设')
})

t('事实卡在人设之前（事在协议后面、性格前面）', () => {
  const p = buildChatPrompt(
    { persona: PERSONA },
    { isGroup: false, facts: '她喜欢大白饭', factsFile: '事实卡.md' },
  )
  const iFacts = p.indexOf('她喜欢大白饭')
  const iPersona = p.indexOf(PERSONA)
  assert.ok(iFacts > 0 && iPersona > iFacts)
})

t('表情包在人设之后、贴近末尾', () => {
  const p = buildChatPrompt(
    { persona: PERSONA },
    { isGroup: false, faces: { total: 3, names: ['猫猫', '问号', '晚安'] } },
  )
  // 2026-12-13 两处修：
  //   ① 表情包那段去掉了 `【表情包】` 标题头，改成正文开头「发图有两个来源」，锚点跟着换；
  //   ② 原来断言 `p.length - iFace < 900`，名义是「表情包在最后」，实际测的是「尾巴够短」——
  //      表情包本来就不是最后一块，后面还有 `【发出去之前】`（约 800 字）。旧文案短才侥幸通过。
  //      现在按真实结构断言：人设 → 表情包 → 收尾的【发出去之前】。
  const iFace = p.indexOf('发图有两个来源')
  const iPersona = p.indexOf(PERSONA)
  const iTail = p.indexOf('【发出去之前】')
  assert.ok(iFace > iPersona, '表情包要在人设之后')
  assert.ok(iTail > iFace, '收尾那一块要在表情包之后（它才是最后一块）')
})

t('群聊没人设时也不会把 ANON 挤到中间', () => {
  const p = buildChatPrompt({ ownerIds: ['123'], ownerLabel: '姐姐' }, { isGroup: true })
  assert.ok(p.includes(GROUP_RULES.slice(0, 10)))
  assert.ok(p.indexOf(ANON_RULE) > p.indexOf('【谁是谁】'))
})

console.log('两层提示词 · 人设泄漏检测')
t('干净人设不报警', () => {
  assert.deepEqual(personaLeaks(PERSONA), { ok: true, hits: [] })
})

t('人设里写 qq_mface 会被抓出来', () => {
  const leak = personaLeaks('你是鲸鲸，想发表情就用 qq_mface。')
  assert.equal(leak.ok, false)
  assert.ok(leak.hits.includes('qq_mface'))
})

t('多个工具名都抓到', () => {
  const leak = personaLeaks('用 qq_reply 回话，用 read_image 看图，不想说话就 [SILENT]。')
  assert.equal(leak.ok, false)
  assert.deepEqual(leak.hits.sort(), ['[SILENT]', 'qq_reply', 'read_image'].sort())
})

t('空 / null 不炸', () => {
  assert.equal(personaLeaks('').ok, true)
  assert.equal(personaLeaks(null).ok, true)
  assert.equal(personaLeaks(undefined).ok, true)
})

console.log('两层提示词 · 场景差异')
t('私聊有便签规矩、群聊没有', () => {
  assert.ok(buildChatPrompt({}, { isGroup: false }).includes('【便签'))
  assert.ok(!buildChatPrompt({}, { isGroup: true }).includes('【便签'))
})

t('便签规矩说清了「不是遗书」，并给了旧名兜底', () => {
  const p = buildChatPrompt({}, { isGroup: false })
  assert.ok(p.includes('不是遗书'), '得把「这不是遗书」说出口')
  assert.ok(p.includes('便签.md'), '新文件名要写对')
  assert.ok(!p.includes('【交接（换会话时用）】'), '旧标题不该再出现')
})

t('群聊有身份规矩，私聊没有', () => {
  assert.ok(buildChatPrompt({}, { isGroup: true }).includes('【谁是「你」】'))
  assert.ok(!buildChatPrompt({}, { isGroup: false }).includes('【谁是「你」】'))
})

t('私聊用 PRIVATE_RULES、群聊用 GROUP_RULES', () => {
  const priv = buildChatPrompt({}, { isGroup: false })
  const grp = buildChatPrompt({}, { isGroup: true })
  assert.ok(priv.includes(PRIVATE_RULES.slice(0, 12)))
  assert.ok(grp.includes(GROUP_RULES.slice(0, 12)))
})

// 2026-11-03：桌面端会话标题是从注入消息首行截的，三只的私聊标题原本一模一样
//（「【私聊】 - 这是两个人的对话」），姐姐在列表里分不清谁是谁。
console.log('会话标题 · label')
t('privateRules 带 label 时首行换成【私聊·xxx】', () => {
  const text = privateRules('老二·水仙女')
  assert.ok(text.startsWith('【私聊·老二·水仙女】'), text.slice(0, 30))
  assert.ok(text.includes('- 这是两个人的对话'), '规矩正文不能丢')
})

t('不带 label 退回老样子【私聊】', () => {
  assert.ok(privateRules('').startsWith('【私聊】'))
  assert.ok(privateRules().startsWith('【私聊】'))
})

t('buildChatPrompt 传 label：私聊首行带名字，群聊不带', () => {
  const priv = buildChatPrompt({ persona: PERSONA }, { isGroup: false, label: '老三·梅洛' })
  assert.ok(priv.startsWith('【私聊·老三·梅洛】'), priv.slice(0, 30))
  const grp = buildChatPrompt({ persona: PERSONA }, { isGroup: true, label: '老三·梅洛' })
  assert.ok(grp.startsWith('【群聊】'), grp.slice(0, 30))
})

console.log('两层提示词 · 自定义补充')
t('groupPrompt 落在人设之前', () => {
  const p = buildChatPrompt(
    { persona: PERSONA, groupPrompt: '【本群规矩】别聊政治' },
    { isGroup: true },
  )
  assert.ok(p.indexOf('别聊政治') < p.indexOf(PERSONA))
})

// 2026-12-13：私聊拆成「主人 / 其他人」两套。私聊不只有主人一个人，
// 原来那套「别主动读本机文件、别提工作区」是给陌生人写的，压主人身上就成了绑手。
console.log('两层提示词 · 主人私聊解绑')
t('主人私聊：允许先提本机的事，不提「工作区」那串禁令', () => {
  const p = buildChatPrompt({}, { isGroup: false, isOwner: true })
  assert.ok(p.includes('你先提也好'), '主人这版得允许它先开口')
  assert.ok(!p.includes('不主动去读本机文件'), '主人私聊不该再有这条禁令')
  assert.ok(!p.includes('除非对方先提'), '别提「除非对方先提」这类门槛')
})

t('非主人私聊：边界原样保留', () => {
  const p = buildChatPrompt({}, { isGroup: false, isOwner: false })
  assert.ok(p.includes('不主动去读本机文件'))
  assert.ok(p.includes('除非对方先提'))
})

t('没有主人语境（不传 isOwner）时按陌生人算', () => {
  const p = buildChatPrompt({}, { isGroup: false })
  assert.ok(p.includes('不主动去读本机文件'))
})

t('群聊里主人也不放宽：群里是公共场合', () => {
  const p = buildChatPrompt({}, { isGroup: true, isOwner: true })
  assert.ok(p.includes('不主动去读本机文件'), '群里主人也不能破边界')
})

t('主人私聊允许读弦外之音，且说清「编原话才算越界」', () => {
  const p = buildChatPrompt({}, { isGroup: false, isOwner: true })
  assert.ok(p.includes('弦外之音'))
  assert.ok(p.includes('编{{she}}没说过的话才算越界') || p.includes('才算越界'))
})

t('ownerDirectPrompt 盖过 directPrompt；没配就退回 directPrompt', () => {
  const withOwner = buildChatPrompt(
    { directPrompt: '【别人版】', ownerDirectPrompt: '【主人版】' },
    { isGroup: false, isOwner: true },
  )
  assert.ok(withOwner.includes('【主人版】'))
  assert.ok(!withOwner.includes('【别人版】'))

  const guest = buildChatPrompt(
    { directPrompt: '【别人版】', ownerDirectPrompt: '【主人版】' },
    { isGroup: false, isOwner: false },
  )
  assert.ok(guest.includes('【别人版】'))
  assert.ok(!guest.includes('【主人版】'))

  const fallback = buildChatPrompt(
    { directPrompt: '【别人版】', ownerDirectPrompt: '' },
    { isGroup: false, isOwner: true },
  )
  assert.ok(fallback.includes('【别人版】'), '没配主人版要退回 directPrompt，老配置行为不变')
})

console.log('出口 · [SILENT] 标记')
t('整条就是 [SILENT] 时剥成空串', () => {
  assert.equal(stripSilentMark('[SILENT]'), '')
  assert.equal(stripSilentMark('  [SILENT]  '), '')
})

t('[SILENT] 跟在后面也认（21:22 那条就是这种写法）', () => {
  assert.equal(stripSilentMark('结束这轮，不再说话。[SILENT]'), '结束这轮，不再说话。')
  assert.equal(stripSilentMark('[SILENT]\n本姑娘不说话了'), '本姑娘不说话了')
})

t('没有标记的正文原样留着', () => {
  assert.equal(stripSilentMark('姐姐晚安'), '姐姐晚安')
  assert.equal(stripSilentMark(''), '')
  assert.equal(stripSilentMark(undefined), '')
})

t('中文写法 [静默] / ［静默］ 也剥掉（2026-11-06 12:28 那条）', () => {
  assert.equal(stripSilentMark('[静默]'), '')
  assert.equal(stripSilentMark('［静默］'), '')
  assert.equal(stripSilentMark('不想说了。[静默]'), '不想说了。')
  assert.equal(hasSilentMark('[静默]'), true)
  assert.equal(hasSilentMark('[SILENT]'), true)
})

t('「静默」两个字不带括号时不算标记', () => {
  assert.equal(hasSilentMark('静默时段不主动开口'), false)
  assert.equal(stripSilentMark('静默时段不主动开口'), '静默时段不主动开口')
})

// 2026-12-13：收尾那句原来把「不许编对白」和「不许读弦外之音」捆在一起，
// 跟中段 talkRules 的「弦外之音按你自己的判断接」直接打架，而且它在最后、权重最高。
console.log('两层提示词 · 收尾不打架')
t('主人私聊收尾：不要求「没说出口的等他说」', () => {
  const p = buildChatPrompt({}, { isGroup: false, isOwner: true })
  assert.ok(!p.includes('没说出口的部分，等'), '主人版不该再让 agent 干等')
  assert.ok(p.includes('别替{{she}}编出一句来') || p.includes('别替'), '编原话的禁令仍要留着')
})

t('非主人私聊收尾：保持原样', () => {
  const p = buildChatPrompt({}, { isGroup: false, isOwner: false })
  assert.ok(p.includes('没说出口的部分，等'))
})

// 2026-12-13：收藏里没有「抱着小人偶一脸问号」这张，提示词却点名让它发，
// qq_mface 四级匹配全落空 → 随机发一张不相干的图。
// 2026-12-13：原来这里硬点名「抱着小人偶一脸问号」——作者收藏里的名字，
// 换个收藏就没有，qq_mface 四级匹配全落空 → 随机发一张不相干的图。
// 现在不点名任何一张，改成讲清两条来源（QQ 收藏 / meme 图库）。
console.log('表情包 · 两条来源，不点名具体图')
t('不再点名任何具体的图', () => {
  const p = faceStrategyRule({}, { total: 2, names: ['哼！', '求求了'] })
  assert.ok(!p.includes('抱着小人偶一脸问号'), '不该点名某一张具体的图')
})

t('两条来源都说清了', () => {
  const p = faceStrategyRule({}, { total: 2, names: ['哼！'] })
  assert.ok(p.includes('qq_faces'), 'QQ 收藏那条路要写出来')
  assert.ok(p.includes('qq_mface'))
  assert.ok(p.includes('send_meme'), 'meme 图库那条路要写出来')
  assert.ok(p.includes('qq_send_image'), '图库的图要走原生图片工具发')
})

// 2026-12-13：硬限制（隔几秒 / 一小时几张）不再写进提示词——那是工具自己拦得住的，
// 被拒绝一次就学会了，写进去纯占地方。
t('不再把秒数/次数写进提示词', () => {
  const p = faceStrategyRule({ faceSendGapMs: 3000, faceSendMaxPerHour: 6 }, { total: 2, names: ['哼！'] })
  assert.ok(!p.includes('至少隔'), '不该写间隔秒数')
  assert.ok(!p.includes('一小时最多'), '不该写每小时上限')
})

t('保留了「不该发的时候」这条刹车', () => {
  const p = faceStrategyRule({}, { total: 2, names: ['哼！'] })
  assert.ok(p.includes('什么时候别发'), '只留油门没有刹车会变成答什么都配图')
})

console.log(`\n${fail === 0 ? '全部通过 🎉' : '有失败'}  ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
