/**
 * 通用小工具：不依赖 ctx / client 的纯函数。
 *
 * 这里只做转换和判断，不校验内容格式——能不能解析由接收方决定。
 */
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

/** 视为本机回环的 host 写法 */
const LOOPBACK_HOSTS = new Set(['localhost', '::1', '[::1]', '0.0.0.0'])

/**
 * 判断给定的WebSocket URL是否为本地端点
 * @param {string} wsUrl - 需要检查的WebSocket URL
 * @returns {boolean} 如果是本地端点则返回true，否则返回false
 */
export function isLocalEndpoint(wsUrl) {
  // 将输入转换为字符串并去除首尾空格，如果为空则返回false
  const raw = String(wsUrl ?? '').trim()
  if (!raw) return false

  let host = ''
  try {
    // 尝试使用URL解析器获取主机名
    host = new URL(raw).hostname
  } catch {
    // 如果URL解析失败，则使用正则表达式提取主机部分
    const m = /^(?:wss?:\/\/)?(\[[^\]]*\]|[^/:?#]*)/i.exec(raw)
    host = m?.[1] ?? ''
  }
  // 将主机名转换为小写
  host = host.toLowerCase()

  // 检查主机名是否在回环主机集合中
  if (LOOPBACK_HOSTS.has(host)) return true
  // 127.0.0.0/8 整段都是回环（RFC 1122），不只是 127.0.0.1
  return /^127(?:\.\d{1,3}){3}$/.test(host)
}

/**
 * 检查给定的是不是本机绝对路径
 * @param {string|undefined|null} file - 需要检查的文件路径
 * @returns {boolean} 是绝对路径返回true，否则返回false
 */
export function isLocalPath(file) {
  // 空值直接否掉，其余只认绝对路径（相对路径没有可靠基准，调用方拿到的就是绝对路径）
  return isAbsolute(String(file ?? '').trim())
}

/**
 * 将文件大小（字节）转换为MB（兆字节）并保留一位小数
 * @param {number} size - 文件大小，单位为字节
 * @returns {string} 返回转换后的MB值，保留一位小数
 */
export function sizeToMB(size) {
  return (size / 1048576).toFixed(1) // 1048576是1MB对应的字节数，使用toFixed(1)保留一位小数
}

/**
 * 获取文件大小
 * @param {string} file - 文件的绝对路径
 * @returns {Promise<number>} 返回文件大小，单位为字节，如果文件不存在或无法获取则返回0
 */
export async function getFileSize(file) {
  const src = String(file ?? '').trim() // 将输入转换为字符串并去除首尾空格
  // 如果输入为空或不是绝对路径，则返回0
  if (!isLocalPath(src)) return 0
  try {
    // 尝试获取文件状态并返回文件大小
    return (await stat(src)).size
  } catch {
    // 如果获取文件状态失败，则返回0
    return 0
  }
}

/**
 * 把本地文件读成 `base64://` 前缀的 Base64 编码字符串
 * @param {string} file - 文件的绝对路径
 * @returns {Promise<string>} - 带 `base64://` 前缀的 Base64 字符串；读不出来就抛错
 */
export async function fileToBase64(file) {
  // 预处理参数：处理空值，强制转为字符串，并去除首尾空白字符
  const src = String(file ?? '').trim()
  if (!src) throw new Error('内容为空')
  try {
    // 读取本地文件内容，转为 Base64 字符串，拼上统一的 base64:// 前缀返回
    return `base64://${(await readFile(src)).toString('base64')}`
  } catch (err) {
    // 文件不存在或读不动：把原因带出去，调用方转成给模型的 reason
    throw new Error(`读不出来这个文件：${err?.message ?? err}`)
  }
}

/**
 * 从 OneBot 的发送回执里取 message_id，取不到返回 null。
 *
 * ⚠️ **不能拿「id > 0」当成功判据**。NapCat / QQ 的 message_id 是 int32，
 * 会溢出成负数——实测同一账号连续发三条，第二条起就是负数：
 *
 *   #1 message_id=217576539   #2 message_id=-664014096   #3 message_id=-1536063450
 *
 * 原来的 `Number(...) > 0` 于是把「已经发出去的图」判成失败，
 * 模型收到的回执是「收藏的图片发不出去」，可她那边明明收到了。
 * 现在只区分「有没有 id」，正负都算成功。
 *
 * @param {any} result  client.call() 的 resolve 值（可能已经剥过一层 data）
 * @returns {number|null}
 */
export function sentIdOf(result) {
  const raw = result?.message_id ?? result?.data?.message_id
  if (raw === undefined || raw === null || raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

/**
 * 把发出去的消息记到会话记录上（撤回工具要用）。
 * 跟 sentIdOf 配套：负数也是合法 id，照样记。
 */
export function rememberSentId(record, id) {
  if (!record || id === null || id === undefined) return
  const n = Number(id)
  if (!Number.isFinite(n)) return
  record.lastSentMessageId = n
}
