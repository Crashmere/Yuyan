import { onBeforeUnmount, onMounted } from 'vue'
import { toast } from '../ui/toast'

export type ModeSinglePress = 'arm' | 'reset' | false

// Capture checks the UI before an Escape handler closes it. Starting a block/line selection
// from a caret arms the 0.4s double-press window; canceling an existing selection resets it
// so fast cancellation never exits the editor unexpectedly.
export function useModeShortcut(key: string, hint: string | null, eligible: (event: KeyboardEvent) => boolean, run: () => void, onSinglePress?: (event: KeyboardEvent) => ModeSinglePress) {
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let dismiss: (() => void) | undefined
  let candidate: KeyboardEvent | undefined
  const reset = () => {
    last = -Infinity
    candidate = undefined
    clearTimeout(timer)
    dismiss?.()
  }
  const press = (showHint: boolean) => {
    clearTimeout(timer)
    dismiss?.()
    const now = performance.now()
    if (now - last < 400) {
      reset()
      run()
    } else {
      last = now
      if (showHint && hint) timer = setTimeout(() => { dismiss = toast(hint, 'info', { key: 'mode-hint', ms: 1800 }) }, 400)
    }
  }
  const capture = (e: KeyboardEvent) => {
    candidate = undefined
    const scopeSelector = `[data-mode-shortcut="${key}"]`
    const scope = e.target instanceof Element && e.target.closest(scopeSelector)
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || (e.shiftKey && key === 'Escape') || e.key.toLowerCase() !== key.toLowerCase()
      || !eligible(e) || (e.target instanceof Element && e.target.closest('.yy-calendar-panel') && !scope) || document.querySelector(`[role="dialog"]:not(${scopeSelector}), [role="menu"], dialog[open], .yy-find, .yy-slash, .yy-doc-link-suggestion, .cm-search, .yy-code-search, .cm-tooltip-autocomplete, .yy-format-painting, .yy-editor-outline .is-reordering, .yy-columns.is-resizing, .yy-board-view.has-picked`)) {
      reset()
      return
    }
    // Holding the key does not count as a second press or extend the double-press window.
    if (e.repeat) return
    // A second press inside the double-press window exits immediately without mutating selection.
    if ((onSinglePress || scope) && performance.now() - last < 400) {
      e.preventDefault()
      e.stopPropagation()
      reset()
      run()
      return
    }
    // Opted-in block controls join the page sequence before their local handlers stop bubbling.
    const action = onSinglePress?.(e) ?? false
    if (action === 'reset') {
      e.preventDefault()
      e.stopPropagation()
      reset()
    } else if (action === 'arm' || scope) {
      e.preventDefault()
      e.stopPropagation()
      press(false)
    } else candidate = e
  }
  const bubble = (e: KeyboardEvent) => {
    if (candidate !== e) return
    // ProseMirror always prevents the browser's native Escape, even when no command ran.
    // Its open panels were excluded during capture; CodeMirror still owns handled Escapes.
    const plainEditor = e.target instanceof Element && e.target.closest('.ProseMirror') && !e.target.closest('.cm-editor')
    if (e.defaultPrevented && !(key === 'Escape' && plainEditor)) { reset(); return }
    e.preventDefault()
    press(true)
  }
  onMounted(() => {
    window.addEventListener('keydown', capture, true)
    window.addEventListener('keydown', bubble)
    window.addEventListener('pointerdown', reset, true)
    window.addEventListener('input', reset, true)
    window.addEventListener('compositionstart', reset, true)
    window.addEventListener('blur', reset)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', capture, true)
    window.removeEventListener('keydown', bubble)
    window.removeEventListener('pointerdown', reset, true)
    window.removeEventListener('input', reset, true)
    window.removeEventListener('compositionstart', reset, true)
    window.removeEventListener('blur', reset)
    reset()
  })
}
