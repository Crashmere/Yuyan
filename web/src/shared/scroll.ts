// Navigation always lands immediately. A heading selected from the outline or a link gets a
// soft green row for two seconds, without writing styles or attributes into the editable document.
let headingCue: Animation | undefined

export function clearJumpCue() {
  headingCue?.cancel()
  headingCue = undefined
}

export function scrollToPosition(scroller: HTMLElement, position: { top?: number; left?: number }) {
  clearJumpCue()
  const top = Math.max(0, Math.min(position.top ?? scroller.scrollTop, scroller.scrollHeight - scroller.clientHeight))
  const left = Math.max(0, Math.min(position.left ?? scroller.scrollLeft, scroller.scrollWidth - scroller.clientWidth))
  scroller.scrollTo({ left, top, behavior: 'instant' })
}

// A code-line target must be visible inside its block before positioning the page. Other nested
// scrollers keep their positions. Honour heading margins, including the editor's toolbar.
export function scrollToElement(target: Element, block: 'start' | 'center' = 'start', indicateHeading = false) {
  const scroller = document.scrollingElement as HTMLElement | null
  if (!scroller || !target.isConnected) return
  const code = target.closest<HTMLElement>('pre[data-enhanced] > code')
  if (code && code !== target && code.scrollHeight > code.clientHeight) {
    const rect = target.getBoundingClientRect(), frame = code.getBoundingClientRect()
    if (rect.top < frame.top || rect.bottom > frame.top + code.clientHeight) {
      scrollToPosition(code, { top: code.scrollTop + rect.top - frame.top - Math.max(0, (code.clientHeight - rect.height) / 2) })
    }
  }
  const rect = target.getBoundingClientRect(), style = getComputedStyle(target)
  const margin = parseFloat(style.scrollMarginTop) || 0
  const offset = block === 'center' ? Math.max(margin, (innerHeight - rect.height) / 2) : margin
  scrollToPosition(scroller, { top: scroller.scrollTop + rect.top - offset })
  if (!indicateHeading || !target.matches('h1,h2,h3,h4,h5,h6')) return
  const background = style.getPropertyValue('--yy-primary-soft').trim()
  const radius = style.getPropertyValue('--yy-radius').trim()
  const original = { backgroundColor: style.backgroundColor, borderRadius: style.borderRadius }
  const highlight = { backgroundColor: background, borderRadius: radius }
  const frames = matchMedia('(prefers-reduced-motion: reduce)').matches ? [highlight, highlight] : [
    { ...original, easing: 'ease-in-out' },
    { ...highlight, offset: 500 / 2200 },
    { ...highlight, offset: 1700 / 2200, easing: 'ease-in-out' },
    original,
  ]
  const animation = target.animate(frames, { duration: 2200 })
  headingCue = animation
  animation.onfinish = () => { if (headingCue === animation) headingCue = undefined }
}

function wheelDeltaY(event: WheelEvent, scroller: HTMLElement): number {
  if (event.deltaMode === 1) {
    const line = parseFloat(getComputedStyle(scroller).lineHeight)
    return event.deltaY * (Number.isFinite(line) && line > 0 ? line : 24)
  }
  if (event.deltaMode === 2) return event.deltaY * Math.min(scroller.clientHeight, innerHeight)
  return event.deltaY
}

function outerVerticalScroller(from: HTMLElement): HTMLElement | null {
  for (let el = from.parentElement; el && el !== document.documentElement && el !== document.body; el = el.parentElement) {
    const overflowY = getComputedStyle(el).overflowY
    if ((overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') && el.scrollHeight > el.clientHeight + 1) {
      return el
    }
  }
  if (getComputedStyle(document.body).overflowY === 'hidden' || getComputedStyle(document.documentElement).overflowY === 'hidden') {
    return null
  }
  const root = document.scrollingElement as HTMLElement | null
  return root && root.scrollHeight > root.clientHeight + 1 ? root : null
}

// Browsers latch wheel and trackpad gestures to a nested scroller and drop excess delta at its
// boundaries even with overscroll-behavior-y: auto. Handle cancelable vertical wheel input over a
// scrollable code area so scrolling chains seamlessly to the outer document once an end is reached.
export function chainNestedWheel(scroller: HTMLElement): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.defaultPrevented || !event.cancelable) return
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    if (scroller.closest('.yy-code-dialog')) return
    if (event.target instanceof Element && event.target.closest('.cm-tooltip, .yy-code-menu')) return
    if (scroller.scrollHeight <= scroller.clientHeight + 1) return
    const overflowY = getComputedStyle(scroller).overflowY
    if (overflowY !== 'auto' && overflowY !== 'scroll' && overflowY !== 'overlay') return
    const outer = outerVerticalScroller(scroller)
    if (!outer) return
    const dy = wheelDeltaY(event, scroller)
    if (!dy) return
    event.preventDefault()
    const prev = scroller.scrollTop
    scroller.scrollTop = prev + dy
    const consumed = scroller.scrollTop - prev
    const atBoundary = dy > 0
      ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1.5
      : scroller.scrollTop <= 1.5
    const remaining = dy - consumed
    if (atBoundary && (dy > 0 ? remaining > 0 : remaining < 0)) {
      if (outer === document.scrollingElement) window.scrollBy({ top: remaining, behavior: 'instant' })
      else outer.scrollBy({ top: remaining, behavior: 'instant' })
    }
  }
  scroller.addEventListener('wheel', onWheel, { passive: false })
  return () => scroller.removeEventListener('wheel', onWheel)
}
