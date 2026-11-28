import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import {
  buildMessageVersions,
  getVisibleMessages,
  type MessageVersions,
} from '../../services/chat/branches.js'
import { selectMessageVersion } from '../../services/chat/store.js'
import type { Session } from '../../services/chat/types.js'
import { closeSearchPanel } from '../search/searchPanelState.js'
import { AssistantMessage } from './AssistantMessage.js'
import { ScrollToBottomContext } from './scrollContext.js'
import { logScroll, scrollMetrics } from '../../services/scrollDebug.js'
import { UserMessage } from './UserMessage.js'
import type { Message } from '../../services/chat/types.js'

/**
 * 会话共用可重试的附件上传失败入口，覆盖当前提问与历史消息中的附件。
 * 点击后按失败的回答重新补传附件并请求。
 */
const getUploadRetryId = (messages: Message[], streaming: boolean) => {
  const last = messages.at(-1)
  return !streaming &&
    last?.role === 'assistant' &&
    last.status === 'error' &&
    last.error?.kind === 'upload' &&
    last.error.retryable
    ? last.id
    : null
}
import styles from './MessageList.module.css'

/** 距底部小于该值时视为在底部，流式内容增长时跟随 */
const STICKY_THRESHOLD = 40
const EMPTY_VERSIONS: MessageVersions = { ids: [], index: -1 }

export const MessageList = ({
  session,
  streaming,
  footer,
}: {
  session: Session
  streaming: boolean
  footer: React.ReactNode
}) => {
  const isMobile = useIsMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const scrollTopRef = useRef(0)
  /** 最近一次由代码设置的位置；用于把「用户在翻滚」与「我们在定位」区分开。 */
  const programmaticScrollRef = useRef(0)
  /** 平滑滚动结束前，不要把它沿途的 scroll 事件当成「用户往上翻了」。 */
  const smoothUntilRef = useRef(0)
  /** 正在跑的平滑滚动；新的定位会取消它，避免两个动画抢同一个 scrollTop。 */
  const smoothRafRef = useRef(0)
  /** 回答生成期间用户是否亲手滚动过：若滚过，结束时不再把视图拽到回答开头。 */
  const userScrolledRef = useRef(false)
  const restoreScrollRef = useRef<{ messageId: string; top: number } | null>(null)
  const messages = getVisibleMessages(session)
  const [previousVersions, setPreviousVersions] = useState(() =>
    buildMessageVersions(session, new Map())
  )
  const versions = useMemo(
    () => buildMessageVersions(session, previousVersions),
    [session, previousVersions]
  )
  if (versions !== previousVersions) {
    setPreviousVersions(versions)
  }
  const lastMessageId = messages.at(-1)?.id
  // 跟随开关不使用 streaming 的渲染期快照：滚动事件是原生的，需要最新值
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming
  // 会话切换时永远落到最新消息；同一会话内出现新消息（提问、回答开始）时，
  // 只有用户本来就停在底部才跟随，正在回看上方内容时保持原位置。
  const previousSessionRef = useRef(session.id)
  const [arrows, setArrows] = useState({ up: false, down: false })
  const measureArrows = useCallback(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
    setArrows({ up: el.scrollTop > 200, down: !nearBottom })
  }, [])
  /** ▲ / ▼ 按「提问」跳转（V1 的行为）：上一条/下一条提问的开头，这样问题
   *  和它的回答同时可见，不会在问答之间来回多跳一次。 */
  const questionAnchors = useCallback((): HTMLElement[] => {
    const el = scrollRef.current
    if (!el) {
      return []
    }
    return [...el.querySelectorAll<HTMLElement>('[data-message-role="user"]')]
  }, [])
  const jumpTop = useCallback(() => {
    logScroll('jump-up', scrollMetrics(scrollRef.current))
    const el = scrollRef.current
    if (!el) {
      return
    }
    const current = el.scrollTop
    const above = questionAnchors()
      .filter((node) => node.offsetTop < current - 8)
      .pop()
    stickyRef.current = false
    el.scrollTo({ top: above ? Math.max(0, above.offsetTop - 12) : 0, behavior: 'smooth' })
  }, [questionAnchors])
  const jumpBottom = useCallback(() => {
    logScroll('jump-down', scrollMetrics(scrollRef.current))
    const el = scrollRef.current
    if (!el) {
      return
    }
    const below = questionAnchors().find((node) => node.offsetTop > el.scrollTop + 8)
    if (below) {
      stickyRef.current = false
      el.scrollTo({ top: below.offsetTop - 12, behavior: 'smooth' })
      return
    }
    stickyRef.current = true
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [questionAnchors])
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current
    logScroll('scrollToBottom', scrollMetrics(el, {
      sticky: stickyRef.current,
      streaming: streamingRef.current,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement.tagName : null,
    }))
    if (!el || !stickyRef.current) {
      return
    }
    // 回答生成中、或用户正在输入框里打字时绝不自动滚动：视图停在阅读位置，
    // 输入框长高也不会把聊天拽下去。只有 ▼（jumpBottom）会主动滚动。
    if (streaming) {
      return
    }
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement.matches('textarea, input')
    ) {
      return
    }
    el.scrollTop = el.scrollHeight
    scrollTopRef.current = el.scrollTop
    programmaticScrollRef.current = Date.now()
  }, [streaming])

  /**
   * 贴到底部，不受「输入框聚焦时不滚动」的保护限制。
   *
   * `smooth` 用于用户按出来的移动（点进输入框、开始打字）：一次跨几百像素的
   * 瞬移在手机上看很晕。内容增长时的微调仍然是即时的，那种每次只动几像素，
   * 平滑反而会拖出延迟。
   */
  const forceBottom = useCallback((smooth = false) => {
    const el = scrollRef.current
    if (!el) return
    if (smoothRafRef.current) {
      cancelAnimationFrame(smoothRafRef.current)
      smoothRafRef.current = 0
    }
    const target = el.scrollHeight - el.clientHeight
    const gentle = smooth && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (gentle && Math.abs(target - el.scrollTop) > 4) {
      // 自己算缓动，而不是 scrollTo({behavior:'smooth'})：原生动画的时长随
      // 距离增长，翻很远时能拖上一秒多；这里固定 340ms，看起来是同一个动作。
      const start = el.scrollTop
      const delta = target - start
      // 420ms 的 easeInOutCubic：起步轻、收尾轻。easeOut 起步就是全速，
      // 翻很远时第一帧冲出去几千像素，仍然显得突然。
      const duration = 420
      const began = performance.now()
      smoothUntilRef.current = began + duration + 120
      const step = (now: number) => {
        const progress = Math.min(1, (now - began) / duration)
        const eased =
          progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2
        el.scrollTop = start + delta * eased
        if (progress < 1) {
          smoothRafRef.current = requestAnimationFrame(step)
        } else {
          smoothRafRef.current = 0
          scrollTopRef.current = el.scrollTop
          programmaticScrollRef.current = Date.now()
        }
      }
      smoothRafRef.current = requestAnimationFrame(step)
      scrollTopRef.current = el.scrollTop
      programmaticScrollRef.current = Date.now()
      return
    }
    el.scrollTop = el.scrollHeight
    scrollTopRef.current = el.scrollTop
    programmaticScrollRef.current = Date.now()
  }, [])

  // 开始输入就回到最新位置。即使刚才翻到了很早的回答，只要点进输入框或
  // 打出第一个字，视图就回到当前输入（ChatGPT 的行为）：输入框在底部，写
  // 的内容和正在生成的回答都应该在眼前。
  useEffect(() => {
    const jumpToComposer = (reason: string) => {
      const el = scrollRef.current
      if (!el) return
      logScroll('jump-composer', scrollMetrics(el, { reason }))
      stickyRef.current = true
      userScrolledRef.current = false
      forceBottom(true)
      measureArrows()
    }
    const onKeyboard = (event: Event) => {
      if (!(event as CustomEvent<{ open: boolean }>).detail?.open) return
      // The keyboard opens for two fields: the composer at the bottom and the
      // editor of an earlier message, which sits inside the conversation. When
      // it is the editor, jumping to the composer scrolled the editor off the
      // top of the screen — the bubble was replaced by a sliver of its border.
      const active = document.activeElement
      if (active instanceof HTMLElement && active.closest('[data-message-editor]')) {
        return
      }
      // 键盘弹出就是准备输入：贴在底部，别让新文字长在键盘后面。
      jumpToComposer('keyboard')
    }
    // 只有真的开始打字才回到最新位置。仅仅聚焦输入框（桌面壳每次打开面板
    // 都会聚焦）不该把正在阅读的长回答拽到底部——那让复制一小段变得没法用。
    const onCompose = (event: Event) => {
      if (!(event as CustomEvent<{ typing?: boolean }>).detail?.typing) return
      jumpToComposer('typing')
    }
    window.addEventListener('ds:keyboard', onKeyboard)
    window.addEventListener('ds:compose', onCompose)
    return () => {
      window.removeEventListener('ds:keyboard', onKeyboard)
      window.removeEventListener('ds:compose', onCompose)
    }
  }, [forceBottom, measureArrows])

  useEffect(
    () => () => {
      if (smoothRafRef.current) cancelAnimationFrame(smoothRafRef.current)
    },
    []
  )

  // 内容、键盘和输入框高度变化时，继续遵循当前跟随状态。
  useLayoutEffect(() => {
    const content = contentRef.current
    const scroll = scrollRef.current
    if (!content || !scroll) {
      return
    }
    const observer = new ResizeObserver(() => {
      logScroll('resize', scrollMetrics(scrollRef.current, { streaming: streamingRef.current }))
      // 键盘开着就是在输入：输入框长高、回答继续生成，都应该把底部留在
      // 屏幕里。键盘关着时维持原来的规则（聚焦输入框不自动滚动）。
      if (document.body.classList.contains('keyboard-open')) {
        if (stickyRef.current) forceBottom()
      } else {
        scrollToBottom()
      }
      // 回答增长时箭头要跟着出现，否则看不到「回到最新」的入口。
      measureArrows()
    })
    observer.observe(content)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [forceBottom, isMobile, scrollToBottom, measureArrows])

  // 切换版本后将选择器留在原位置，避免回答长短变化导致操作区跳出视口。
  useLayoutEffect(() => {
    const anchor = restoreScrollRef.current
    const scroll = scrollRef.current
    if (anchor && scroll) {
      const switcher = scroll.querySelector<HTMLElement>(
        `[data-message-version="${CSS.escape(anchor.messageId)}"]`
      )
      if (switcher) {
        scroll.scrollTop += switcher.getBoundingClientRect().top - anchor.top
      }
      restoreScrollRef.current = null
      return
    }
    const switched = previousSessionRef.current !== session.id
    previousSessionRef.current = session.id
    if (switched) {
      // 新会话的第一条消息：此刻流已经开始，scrollToBottom 的生成中保护会
      // 拒绝滚动——直接定位（这是跳转失效的根因）。
      const first = scrollRef.current
      logScroll('session-switch', scrollMetrics(first, { session: session.id }))
      if (first) {
        first.scrollTop = first.scrollHeight
        scrollTopRef.current = first.scrollTop
        programmaticScrollRef.current = Date.now()
        logScroll('session-switch-scrolled', scrollMetrics(first))
      }
      stickyRef.current = false
      measureArrows()
      userScrolledRef.current = false
      return
    }
    // 新消息（发出提问、回答到达）：把最后一条提问定位到视口顶部，回答在它
    // 下面展开——和 ChatGPT 一致：你从问题开始读，回答往下长，视图不动。
    //
    // 两个例外来自真实的长文粘贴：一条提问可能比视口还高（整篇文档），
    // 顶部定位会把回答整个推到屏幕外，看不到回答开始生成；回答结束时也要
    // 停在回答的开头，而不是又一次回到那个 offsetTop=0 的问题上。
    const el = scrollRef.current
    if (el) {
      // The reader scrolled while the answer was streaming. Nothing below may
      // move the view now: that is the jerk back to the top of the answer.
      if (!streamingRef.current && userScrolledRef.current) {
        measureArrows()
        return
      }
      const questions = [...el.querySelectorAll<HTMLElement>('[data-message-role="user"]')]
      const answers = [...el.querySelectorAll<HTMLElement>('[data-message-role="assistant"]')]
      const lastQuestion = questions.at(-1)
      const view = el.clientHeight
      const questionTarget = (): number => {
        if (!lastQuestion) {
          return el.scrollHeight
        }
        const top = lastQuestion.offsetTop
        // 长提问：把问题的结尾放在视口上方 35% 处，下面留给正在生成的回答。
        if (lastQuestion.offsetHeight > view * 0.6) {
          return top + lastQuestion.offsetHeight - Math.round(view * 0.35)
        }
        return top - 12
      }
      // 回答刚结束（streaming 为 false）时定位到回答开头；已经在看回答、
      // 或用户中途自己滚去读别处了，就不打断。
      const settled = !streamingRef.current ? answers.at(-1) : undefined
      const answerTop = settled ? settled.offsetTop - 12 : null
      // When the reply finishes, put its start at the top of the view. It used
      // to require the answer to be entirely out of view, so a sliver showing
      // counted as "visible" and the view never moved. The reader's own scroll
      // still wins: that guard is above.
      const toAnswer = answerTop !== null && !userScrolledRef.current
      // 手机键盘开着就是在输入：这时不做「问题固定在顶部」的桌面式定位，
      // 直接停在底部。可见区域只有半个屏幕，用户要看到刚问的问题和正在
      // 生成的回答，而不是一个几乎全被键盘盖住的空白区。
      const typing = document.body.classList.contains('keyboard-open')
      const raw = typing ? el.scrollHeight : toAnswer ? (answerTop as number) : questionTarget()
      const max = Math.max(0, el.scrollHeight - el.clientHeight)
      const target = Math.min(Math.max(0, raw), max)
      logScroll('new-message', scrollMetrics(el, {
        questions: questions.length,
        anchorTop: lastQuestion ? Math.round(lastQuestion.offsetTop) : null,
        questionHeight: lastQuestion ? Math.round(lastQuestion.offsetHeight) : null,
        answerTop: answerTop === null ? null : Math.round(answerTop),
        anchor: toAnswer ? 'answer' : 'question',
        target: Math.round(target),
        streaming: streamingRef.current,
      }))
      el.scrollTop = target
      scrollTopRef.current = el.scrollTop
      programmaticScrollRef.current = Date.now()
      logScroll('new-message-scrolled', scrollMetrics(el))
    }
    // 键盘开着时保持跟随，回答继续生成也留在可见区域；键盘关着时沿用
    // 原来的规则（问题置顶，回答向下展开，视图不动）。
    stickyRef.current = document.body.classList.contains('keyboard-open')
    // Only a new question starts a new turn. Clearing this when the answer
    // finished was what let the completion effect scroll back to the start.
    if (messages.at(-1)?.role === 'user') {
      userScrolledRef.current = false
    }
    measureArrows()
    // `messages` is a fresh array each render; depending on it ran this effect
    // on every render, which loops through measureArrows. The message id is the
    // stable signal that something changed.
  }, [session.id, lastMessageId, streaming, scrollToBottom, measureArrows])

  useEffect(closeSearchPanel, [session.id, lastMessageId])

  const selectVersion = useCallback(
    (messageId: string, anchorTop: number) => {
      if (streaming) {
        return
      }
      restoreScrollRef.current = { messageId, top: anchorTop }
      stickyRef.current = false
      closeSearchPanel()
      selectMessageVersion(session.id, messageId)
    },
    [session.id, streaming]
  )

  // 跨移动端断点时切换滚动层，并保持输入框及当前阅读位置。
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) {
      return
    }
    if (stickyRef.current) {
      scrollToBottom()
    } else {
      el.scrollTop = scrollTopRef.current
    }
    const onScroll = () => {
      if (Date.now() < smoothUntilRef.current) {
        // 平滑滚动仍在进行：只记录位置，不据此改写「跟随」开关。
        scrollTopRef.current = el.scrollTop
        measureArrows()
        return
      }
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICKY_THRESHOLD
      // 代码自己设置的定位也会派发 scroll 事件；只有用户亲手滚动才算「读别处了」。
      if (Date.now() - programmaticScrollRef.current > 120) {
        userScrolledRef.current = true
      }
      // 生成期间不重新开启"跟随"：发送时的一次定位会触发 scroll 事件，如果
      // 在这里重新置 true，回答结束后第一条增长又会把视图拽到末尾。
      // 跟随只在用户亲手滚到底部、或按 ▼ 时开启。
      if (nearBottom && !streamingRef.current) {
        stickyRef.current = true
      } else if (el.scrollTop < scrollTopRef.current) {
        stickyRef.current = false
      }
      scrollTopRef.current = el.scrollTop
      logScroll('scroll', scrollMetrics(el, { sticky: stickyRef.current, streaming: streamingRef.current }))
      measureArrows()
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    measureArrows()
    return () => el.removeEventListener('scroll', onScroll)
  }, [isMobile, scrollToBottom, measureArrows])

  const lastIndex = messages.length - 1
  const uploadRetryId = getUploadRetryId(messages, streaming)
  return (
    <ScrollToBottomContext.Provider value={scrollToBottom}>
      <div ref={isMobile ? undefined : scrollRef} className={styles.container}>
        <div ref={isMobile ? scrollRef : undefined} className={styles.scroll}>
          <div ref={contentRef} className={styles.column}>
            {messages.map((message, index) =>
              message.role === 'user' ? (
                <UserMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  retryUploadId={uploadRetryId}
                  isFirst={index === 0}
                  isLast={index === lastIndex || index === lastIndex - 1}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              ) : (
                <AssistantMessage
                  key={message.id}
                  sessionId={session.id}
                  message={message}
                  isLast={index === lastIndex}
                  streaming={streaming && index === lastIndex}
                  busy={streaming}
                  versions={versions.get(message.id) ?? EMPTY_VERSIONS}
                  onSelectVersion={selectVersion}
                />
              )
            )}
          </div>
        </div>
        {(arrows.up || arrows.down) && (
          <div className={styles.arrows}>
            {arrows.up && (
              <button type="button" className={styles.arrow} aria-label="Scroll to top" onClick={jumpTop}>
                <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M8 12.5V3.5M8 3.5L3.5 8M8 3.5L12.5 8" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
            {arrows.down && (
              <button type="button" className={styles.arrow} aria-label="Scroll to latest" onClick={jumpBottom}>
                <svg width={16} height={16} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M8 3.5V12.5M8 12.5L12.5 8M8 12.5L3.5 8" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        )}
        {footer}
      </div>
    </ScrollToBottomContext.Provider>
  )
}
