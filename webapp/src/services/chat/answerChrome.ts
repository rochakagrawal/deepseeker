/**
 * 回答末尾的「应用读数」：服务端补的时间页脚（_Answered in 22 s · via …_），
 * 以及正文里逐条列出的来源清单（`Sources:` + 一列裸 URL，模型自己写的或服务端
 * 补的都算）。这两样都是界面信息，不是答案正文：
 *  - 来源改由回答下方的来源按钮承载，点开才展开；
 *  - 复制与朗读只取正文，不带时间、页数、URL 清单。
 *
 * 这里只做纯文本切分，不猜语义：清单必须紧贴文末、有明确的标题行、且每一项
 * 都是带 URL 的列表项，否则原样保留（没有标题的裸 URL 列表可能就是答案本身）。
 * 连续两段清单（模型自己列一份、服务端又补一份）会被一起摘掉。
 */

const FOOTER = /\n{2,}_Answered in [^_\n]*_\s*$/
// 服务端补的数据来源行（_Data: Flight tracking_）：屏幕上可留作出处，复制和朗读不要。
const DATA = /\n{2,}_Data: [^_\n]*_\s*$/
// 工具行（_Tools: Web search · Memory saved_）：屏幕上可见，复制和朗读不带。
const TOOLS = /\n{2,}_Tools: [^_\n]*_\s*$/
const HEADING = /^\*{0,2}(?:sources?|references?|citations?|来源|参考资料|參考資料)\s*[:：]?\*{0,2}$/i
const BULLET = /^\s*(?:[-*+•]|\d+[.)])\s+(\S.*)$/
const URL = /https?:\/\/[^\s)>\]]+/i
// 服务端补的核对说明（_(Verification: 8 figures…)_）：屏幕上可留，复制与朗读不要。
const VERIFY = /^_?\(Verification:[^\n]*?\)?_?$/i

export type AnswerChrome = {
  /** 去掉来源清单（页脚保留，除非调用方另作处理） */
  body: string
  /** 被折叠起来、改由来源按钮承载的链接 */
  urls: string[]
  /** 时间页脚（含前置空行），没有时为空串 */
  footer: string
  /** 数据来源行（含前置空行），屏幕显示用，复制与朗读不带 */
  data: string
  /** 工具行（含前置空行），屏幕显示用，复制与朗读不带 */
  tools: string
  /** 核对说明（含前置空行），屏幕显示用，复制与朗读不带 */
  verify: string
}

/**
 * 摘掉正文中**任意位置**的「Sources:」+ 全 URL 列表。
 *
 * 以前只摘文末那一段，但模型会把清单写在自己答案的中间（有的还会写两份），
 * 于是来源就停在正文中间，而页面底部的来源按钮又收不到这些链接。标题行加上
 * 「每一项都是 URL 列表项」这个条件已经足够明确，位置不再限制。
 */
const stripList = (lines: string[]): { lines: string[]; urls: string[] } => {
  const out: string[] = []
  const urls: string[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if (!HEADING.test(lines[i].trim())) {
      out.push(lines[i])
      continue
    }
    const found: string[] = []
    let next = i + 1
    while (next < lines.length) {
      const bullet = BULLET.exec(lines[next])
      const url = bullet ? URL.exec(bullet[1])?.[0] : undefined
      if (!url) {
        break
      }
      // A glued markdown marker ("…tompickering**1. Next…") is not part of the URL.
      found.push(url.replace(/[*`]+.*$/, '').replace(/[.,;:]+$/, ''))
      next += 1
    }
    if (found.length === 0) {
      out.push(lines[i])
      continue
    }
    urls.push(...found)
    i = next - 1
    // 清单拿走后不要把两段正文粘在一起，也不要在末尾留下空行。
    while (out.length > 0 && !out[out.length - 1].trim()) {
      out.pop()
    }
    if (out.length > 0) {
      out.push('')
    }
  }
  return { lines: out, urls }
}

export const splitAnswerChrome = (text: string): AnswerChrome => {
  let body = text.trimEnd()
  let footer = ''
  const foot = FOOTER.exec(body)
  if (foot) {
    footer = foot[0]
    body = body.slice(0, foot.index)
  }
  // 核对说明可能夹在工具行与页脚之间：先摘出来，工具行才能重新贴到文末被识别。
  let verify = ''
  const withoutVerify: string[] = []
  for (const line of body.split('\n')) {
    if (VERIFY.test(line.trim())) {
      verify = `\n\n${line.trim()}`
      continue
    }
    withoutVerify.push(line)
  }
  body = withoutVerify.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
  let data = ''
  const source = DATA.exec(body)
  if (source) {
    data = source[0]
    body = body.slice(0, source.index)
  }
  let tools = ''
  const used = TOOLS.exec(body)
  if (used) {
    tools = used[0]
    body = body.slice(0, used.index)
  }
  const result = stripList(body.split('\n'))
  const urls = result.urls.filter((url, index) => result.urls.indexOf(url) === index)
  body = result.lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
  return { body, urls, footer, data, tools, verify }
}

/**
 * ```map 块由客户端画成地图，坐标不该被朗读或被复制成文本（复制走的是 DOM，
 * 地图块已标 data-copy-strip；这里是兜底，也覆盖流式中的半个块）。
 */
const MAP_FENCE = /```map[^\n]*\n[\s\S]*?(?:```|$)/g

export const stripMapFences = (text: string): string =>
  text.replace(MAP_FENCE, '').replace(/\n{3,}/g, '\n\n').trimEnd()

/** 复制/朗读用的纯正文：来源清单、地图块与时间页脚都去掉。 */
export const plainAnswerText = (text: string): string => stripMapFences(splitAnswerChrome(text).body)

/** Engine marker lines belong to the renderer, never to a visible answer. */
export const stripEngineLeaks = (text: string): string =>
  String(text)
    .replace(/^(?:TRANSITBLOCK|FLIGHTBLOCK|MAPBLOCK|SPECBLOCK):[^\n]*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()

/**
 * Collapse an answer that was stored twice (a model restart or a replayed
 * turn). Mirrors collapseRepeatedAnswer in src/lib/text.js: compare the prose,
 * because the two copies can differ in markdown formatting.
 */
export const collapseRepeatedAnswer = (text: string): string => {
  const value = String(text || '')
  if (value.length < 600) return value
  const normalized: string[] = []
  const map: number[] = []
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]
    if (/[\s*_`#>~-]/.test(ch)) continue
    normalized.push(ch.toLowerCase())
    map.push(i)
  }
  const flat = normalized.join('')
  if (flat.length < 400) return value
  const head = flat.slice(0, 120)
  const second = flat.indexOf(head, 40)
  if (second < Math.floor(flat.length * 0.25)) return value
  const probe = flat.slice(120, 260)
  if (probe.length < 80 || flat.slice(second + 120, second + 260) !== probe) return value
  const cut = map[second]
  if (!Number.isFinite(cut) || cut < 200) return value
  const rest = value.slice(cut)
  const chrome = ['\n\n_(Verification:', '\n\n_Tools:', '\n\n_Data:', '\n\n_Answered in']
  let tailAt = -1
  for (const marker of chrome) {
    const at = rest.indexOf(marker)
    if (at !== -1 && (tailAt === -1 || at < tailAt)) tailAt = at
  }
  const sourcesAt = rest.indexOf('\n\nSources:')
  if (sourcesAt !== -1 && (tailAt === -1 || sourcesAt < tailAt)) tailAt = sourcesAt
  const tail = tailAt === -1 ? '' : rest.slice(tailAt)
  return `${value.slice(0, cut).trimEnd()}${tail}`
}

/** Remove a leading restatement of the task ("The user wants a summary…"). */
export const stripInstructionEcho = (text: string): string => {
  const value = String(text || '')
  const lines = value.split('\n')
  const echo =
    /^(?:the user (?:wants|asked|is asking|would like)|keep (?:it )?(?:compact|short|brief|concise)|use (?:bullet points|bullets)|no preamble|the assistant (?:should|will|must)|as requested[,:]?)/i
  const kept = lines.filter((line) => {
    const bare = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()
    return !echo.test(bare)
  })
  if (kept.length === lines.length) return value
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
