type Mermaid = typeof import('mermaid').default

let mermaidPromise: Promise<Mermaid> | null = null
let renderQueue = Promise.resolve()
let nextId = 0
let elk: unknown = null

/**
 * The app's own palette, so a diagram belongs on the page it sits on instead
 * of looking like a stock Mermaid sample.
 */
const palette = (dark: boolean) => {
  const css = getComputedStyle(document.body)
  const read = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    ink: read("--dsw-alias-label-primary", dark ? "#e8e8e8" : "#1f2328"),
    muted: read("--dsw-alias-label-tertiary", dark ? "#9aa3ab" : "#6b7280"),
    surface: read("--dsw-alias-bg-layer-2", dark ? "#1f1f1f" : "#f7f7f7"),
    border: read("--dsw-alias-border-l2", dark ? "#3a3a3a" : "#d9d9d9"),
    accent: dark ? "#f0a46b" : "#d97a3b",
    note: dark ? "#2e2620" : "#fdf1e6",
  }
}

const loadMermaid = () => {
  mermaidPromise ??= import('mermaid')
    .then((module) => module.default)
    .catch((error: unknown) => {
      mermaidPromise = null
      throw error
    })
  return mermaidPromise
}

/**
 * 转义图片标签，对同一图中的全部标签生效。
 *
 * 分号在 Mermaid 里是语句分隔符：序列图消息里的 `Finished (encrypted; both
 * derive keys)` 会被当成语句结束，整张图解析失败（线上表现为「Mermaid
 * rendering failed」）。箭头后的消息文本把分号换成逗号，语义不变。
 */
const ARROW_MESSAGE = /^(\s*[^:]*?(?:-->>|->>|-->|->|--x|-x|--\)|-\))[^:]*:)(.*)$/

export const sanitizeMermaid = (code: string) =>
  code
    .replace(/<((?:img|image)\s+)/gi, '&lt;$1')
    .split('\n')
    .map((line) => {
      const message = ARROW_MESSAGE.exec(line)
      if (!message) return line
      return `${message[1]}${message[2].replace(/;/g, ',')}`
    })
    .join('\n')

/** 串行执行初始化和绘制，避免不同图表互相覆盖 Mermaid 的全局配置。 */
export const renderMermaid = (
  code: string,
  dark: boolean,
  isCancelled: () => boolean
): Promise<string | null> => {
  const result = renderQueue.then(async () => {
    if (isCancelled() || !code.trim()) {
      return null
    }

    const mermaid = await loadMermaid()
    if (isCancelled()) {
      return null
    }

    // ELK gives branched flows a readable layered layout; Mermaid's default
    // dagre puts sibling branches on top of each other. It is loaded once and
    // only when a diagram is actually drawn.
    if (!elk) {
      try {
        const module = await import('@mermaid-js/layout-elk')
        elk = (module as unknown as { default: unknown }).default || module
      } catch {
        elk = null
      }
    }
    if (elk) {
      try {
        mermaid.registerLayoutLoaders(elk as never)
      } catch {
        // Already registered, or a Mermaid version that refuses it: keep the
        // default layout rather than failing the diagram.
      }
    }

    const c = palette(dark)
    mermaid.initialize({
      theme: 'base',
      securityLevel: 'strict',
      startOnLoad: false,
      suppressErrorRendering: true,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
      themeVariables: {
        fontSize: '14px',
        primaryColor: c.surface,
        primaryTextColor: c.ink,
        primaryBorderColor: c.border,
        secondaryColor: c.surface,
        tertiaryColor: c.surface,
        mainBkg: c.surface,
        nodeBorder: c.border,
        textColor: c.ink,
        lineColor: c.muted,
        clusterBkg: 'transparent',
        clusterBorder: c.border,
        edgeLabelBackground: c.surface,
        actorBkg: c.surface,
        actorBorder: c.border,
        actorTextColor: c.ink,
        signalColor: c.muted,
        signalTextColor: c.ink,
        noteBkgColor: c.note,
        noteBorderColor: c.border,
        noteTextColor: c.ink,
        labelBoxBkgColor: c.surface,
        labelBoxBorderColor: c.border,
        labelTextColor: c.ink,
        titleColor: c.ink,
      },
      // SVG text, not foreignObject HTML: Safari refuses to rasterise a
      // foreignObject when the diagram is exported, and the export is local.
      flowchart: {
        htmlLabels: false,
        curve: 'basis',
        nodeSpacing: 36,
        rankSpacing: 54,
        padding: 10,
        defaultRenderer: 'elk',
      },
      sequence: { mirrorActors: false, actorMargin: 54, boxMargin: 8 },
    })

    const { svg } = await mermaid.render(`standalone-mermaid-${nextId++}`, sanitizeMermaid(code))
    return isCancelled() ? null : svg
  })

  // 某张图失败不阻塞后续图表；调用方仍收到原始任务的错误。
  renderQueue = result.then(
    () => {},
    () => {}
  )
  return result
}
