import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'

/** 窄于 768px 按移动端布局 */
const query = window.matchMedia('not all and (min-width: 768px)')

const subscribe = (onChange: () => void) => {
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

export const useIsMobile = () => useSyncExternalStore(subscribe, () => query.matches)

const preventPageScroll = (event: TouchEvent) => {
  if (event.touches.length !== 1) {
    return
  }
  for (
    let element = event.target instanceof Element ? event.target : null;
    element && element !== document.body;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element)
    const scrollsY =
      /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight
    const scrollsX =
      /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth
    if (scrollsY || scrollsX) {
      return
    }
  }
  event.preventDefault()
}

/** 阻止移动端整页滚动，保留内部可滚动区域的滚动和双指缩放。 */
export const usePreventPageScroll = (enabled: boolean) => {
  useEffect(() => {
    if (!enabled) {
      return
    }
    document.addEventListener('touchmove', preventPageScroll, { passive: false })
    return () => document.removeEventListener('touchmove', preventPageScroll)
  }, [enabled])
}

/** 移动端页面跟随视觉视口，键盘弹出后顶栏和输入框仍留在可见区域。 */
export const useMobileViewport = (enabled: boolean) => {
  const frameRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const frame = frameRef.current
    if (!enabled || !frame) {
      return
    }
    const viewport = window.visualViewport
    const inputSelector = 'textarea, input:not([type="file"])'
    // 键盘检测的基准高度。iOS 在 Safari 和主屏模式下都不改 window.innerHeight，
    // 只缩 visualViewport；用启动时的读数当基准，旋转屏幕时再抬高它。
    let fullHeight = window.innerHeight
    let animationFrame = 0
    const timers: ReturnType<typeof setTimeout>[] = []
    const reset = () => {
      frame.style.removeProperty('--app-viewport-height')
      frame.style.removeProperty('--app-viewport-top')
      frame.style.removeProperty('--app-viewport-left')
      frame.style.removeProperty('--app-viewport-width')
      document.body.classList.remove('keyboard-open')
    }
    const update = () => {
      // 框架始终跟随可视视口，而不只在输入框聚焦时：iOS 主屏（standalone）
      // 模式下 100dvh 比可见区域高，输入框会落到 home 指示条下面。
      // 缩放时读数按比例缩水，换算回布局像素再用。
      const scale = viewport?.scale || 1
      const height = (viewport?.height ?? window.innerHeight) / scale
      const top = (viewport?.offsetTop ?? 0) / scale
      // 键盘弹出时可视视口明显变矮。高度已经缩到键盘上方，所以底部那条
      // home 指示条的安全间距就没有东西可躲了：留着它就是输入框和键盘
      // 之间那一段空白。只在未缩放时判断，双指缩放不是键盘。
      if (height > fullHeight) fullHeight = height
      // 120px 而不是 80：iOS Safari 滚动时地址栏收起也会改变可视视口高度，
      // 那大约 50–60px，不能被当成键盘。
      //
      // 只有触摸设备才有软键盘。macOS 把面板缩小成浮动窗口、或把窗口拖小时，
      // 可视视口同样变矮；以前这被当成「键盘弹出」，于是浮窗里每动一下鼠标、
      // 每次布局变化都会派发 ds:keyboard，把阅读位置拽回回答底部。
      const touch = navigator.maxTouchPoints > 0
      const keyboardOpen = touch && scale === 1 && height < fullHeight - 120
      const wasOpen = document.body.classList.contains('keyboard-open')
      document.body.classList.toggle('keyboard-open', keyboardOpen)
      // 只有真的开了/关了才通知：resize 会连续触发很多次。
      if (keyboardOpen !== wasOpen) {
        window.dispatchEvent(new CustomEvent('ds:keyboard', { detail: { open: keyboardOpen } }))
      }
      frame.style.setProperty('--app-viewport-height', `${height}px`)
      frame.style.setProperty('--app-viewport-top', `${top}px`)
      // 横向只在未缩放时跟随：缩放后 width 是缩小后的 CSS 像素，用它改框架
      // 宽度会把界面挤成一小块。缩放是用户自己要的，交给浏览器平移。
      if (scale === 1) {
        frame.style.setProperty('--app-viewport-left', `${(viewport?.offsetLeft ?? 0) / scale}px`)
        frame.style.setProperty('--app-viewport-width', `${(viewport?.width ?? window.innerWidth) / scale}px`)
      } else {
        frame.style.removeProperty('--app-viewport-left')
        frame.style.removeProperty('--app-viewport-width')
      }
    }
    const scheduleFrame = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(update)
    }
    const schedule = () => {
      // 先同步跟上键盘动画，下一帧再校准 Safari 延迟更新的视口读数。
      update()
      scheduleFrame()
    }
    /**
     * The keyboard is gone but the reading is not.
     *
     * iOS sometimes dismisses the keyboard without a visualViewport resize —
     * tapping outside, or a Focus change it handles itself. The frame then stays
     * at the keyboard's height: the composer sits halfway up the screen and the
     * bottom half is empty black. If no input has focus and the viewport is
     * still short, put the last good height back.
     */
    const restoreIfStale = () => {
      const active = document.activeElement
      const focused = active instanceof HTMLElement && active.matches(inputSelector)
      const viewH = (viewport?.height ?? window.innerHeight) / (viewport?.scale || 1)
      if (focused || viewH >= fullHeight - 120) return
      frame.style.setProperty('--app-viewport-height', `${fullHeight}px`)
      frame.style.setProperty('--app-viewport-top', '0px')
      document.body.classList.remove('keyboard-open')
      window.dispatchEvent(new CustomEvent('ds:keyboard', { detail: { open: false } }))
    }
    const onFocusIn = (event: FocusEvent) => {
      if (!(event.target instanceof Element) || !event.target.matches(inputSelector)) {
        return
      }
      schedule()
      // Safari 报告缩小后的视口可以晚到几百毫秒；分几次校准，最后把仍被
      // 键盘压住的输入框滚进可见区域。
      for (const delay of [350, 800]) {
        timers.push(
          setTimeout(() => {
            update()
            const active = document.activeElement
            if (active instanceof HTMLElement && active.matches(inputSelector) && viewport) {
              const rect = active.getBoundingClientRect()
              const visibleBottom = viewport.offsetTop + viewport.height / (viewport.scale || 1)
              if (rect.bottom > visibleBottom) {
                active.scrollIntoView({ block: 'center' })
              }
            }
          }, delay)
        )
      }
    }

    update()
    viewport?.addEventListener('resize', schedule)
    viewport?.addEventListener('scroll', schedule)
    window.addEventListener('resize', schedule)
    document.addEventListener('focusin', onFocusIn)
    // 等点击和焦点切换完成，避免按钮移动、或切换输入框时短暂恢复全高。
    const onFocusOut = () => {
      scheduleFrame()
      timers.push(setTimeout(restoreIfStale, 450))
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') schedule()
    }
    document.addEventListener('focusout', onFocusOut)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelAnimationFrame(animationFrame)
      for (const timer of timers) clearTimeout(timer)
      viewport?.removeEventListener('resize', schedule)
      viewport?.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      document.removeEventListener('visibilitychange', onVisible)
      reset()
    }
  }, [enabled])

  return frameRef
}
