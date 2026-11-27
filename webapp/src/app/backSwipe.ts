import { useEffect, useRef } from 'react'

/**
 * iOS 式的「右滑返回」：从屏幕左缘往右拖，回到上一层（这里就是会话列表）。
 *
 * 独立的 PWA 没有 Safari 的左缘返回手势，所以自己实现。规则刻意保守：
 *  - 必须从最左边 28px 内开始，正文中间的横滑不触发；
 *  - 横向位移要明显大于纵向，否则那是上下滚动；
 *  - 结束时位移至少 70px、用时不超过 0.8s，避免慢慢拖着也触发。
 * 整个过程不 preventDefault，滚动和代码块的横向滑动都不受影响。
 */
const EDGE_PX = 28
const DISTANCE_PX = 70
const MAX_DRIFT_PX = 70
const MAX_TIME_MS = 800

export const useBackSwipe = (enabled: boolean, onBack: () => void): void => {
  const handler = useRef(onBack)
  handler.current = onBack

  useEffect(() => {
    if (!enabled) {
      return
    }
    let startX = 0
    let startY = 0
    let startedAt = 0
    let tracking = false

    const onStart = (event: TouchEvent) => {
      tracking = false
      if (event.touches.length !== 1) {
        return
      }
      const touch = event.touches[0]
      if (touch.clientX > EDGE_PX) {
        return
      }
      tracking = true
      startX = touch.clientX
      startY = touch.clientY
      startedAt = Date.now()
    }

    const onMove = (event: TouchEvent) => {
      if (!tracking || event.touches.length !== 1) {
        return
      }
      const touch = event.touches[0]
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      // 往左拖、或纵向占优：这是滚动/左滑，不是返回。
      if (dx <= 0 || Math.abs(dy) > Math.abs(dx) + 8 || Math.abs(dy) > MAX_DRIFT_PX) {
        tracking = false
      }
    }

    const onEnd = (event: TouchEvent) => {
      if (!tracking) {
        return
      }
      tracking = false
      const touch = event.changedTouches[0]
      if (!touch) {
        return
      }
      const dx = touch.clientX - startX
      const dy = touch.clientY - startY
      if (dx >= DISTANCE_PX && Math.abs(dy) <= MAX_DRIFT_PX && Date.now() - startedAt <= MAX_TIME_MS) {
        handler.current()
      }
    }

    const onCancel = () => {
      tracking = false
    }

    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchmove', onMove, { passive: true })
    document.addEventListener('touchend', onEnd, { passive: true })
    document.addEventListener('touchcancel', onCancel, { passive: true })
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onCancel)
    }
  }, [enabled])
}
