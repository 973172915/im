import * as React from "react"

const MOBILE_BREAKPOINT = 768
const QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`

/**
 * 订阅 matchMedia，用 useSyncExternalStore 直接读取快照，
 * 避免在 effect 里 setState（React 19 的 set-state-in-effect 规则）。
 */
function subscribe(onChange: () => void) {
  const mql = window.matchMedia(QUERY)
  mql.addEventListener("change", onChange)
  return () => mql.removeEventListener("change", onChange)
}

function getSnapshot() {
  return window.matchMedia(QUERY).matches
}

export function useIsMobile() {
  const isMobile = React.useSyncExternalStore(subscribe, getSnapshot, () => false)
  return isMobile
}
