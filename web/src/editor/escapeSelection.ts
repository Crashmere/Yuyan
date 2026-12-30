import type { Editor } from '@tiptap/core'
import { simplifySelection } from '@codemirror/commands'
import { GapCursor } from '@tiptap/pm/gapcursor'
import { Selection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { codeEditorIn, type CodeEditor, type CodeHost } from '../code/editor'
import { BlockSelection, restoreCaretFromBlockSelection, selectCurrentBlock } from './blockSelection'

export type EscapeResult = 'arm' | 'reset' | false

const inputEscOrigin = new WeakMap<HTMLInputElement | HTMLTextAreaElement, { from: number; to: number; origin: number }>()
const codeEscRange = new WeakMap<CodeEditor, { from: number; to: number; origin: number }>()
const codeBlockOrigin = new WeakMap<Editor, { blockPos: number; codeOffset: number }>()
const cellEscOrigin = new WeakMap<Editor, { cellPos: number; caret: number }>()

function codeBlockPosFor(editor: Editor, codeHost: HTMLElement): number | null {
  const { doc, selection } = editor.state
  if (selection.$from.parent.type.name === 'codeBlock') return selection.$from.before()
  const wrapper = codeHost.closest('.yy-codeblock') ?? codeHost
  try {
    const pos = editor.view.posAtDOM(wrapper, 0)
    const $pos = doc.resolve(pos)
    for (let d = $pos.depth; d > 0; d--) {
      if ($pos.node(d).type.name === 'codeBlock') return $pos.before(d)
    }
    if ($pos.nodeAfter?.type.name === 'codeBlock') return $pos.pos
    if ($pos.nodeBefore?.type.name === 'codeBlock') return $pos.pos - $pos.nodeBefore.nodeSize
  } catch {
    // Node view not mounted in editor DOM.
  }
  return null
}

export function isEscCodeSelection(editor: Editor): boolean {
  const { selection } = editor.state
  if (selection.empty || !selection.$from.sameParent(selection.$to) || selection.$from.parent.type.name !== 'codeBlock') return false
  const dom = editor.view.nodeDOM(selection.$from.before())
  const code = dom instanceof Element ? codeEditorIn(dom) : undefined
  if (!code) return false
  const saved = codeEscRange.get(code)
  if (!saved) return false
  const main = code.view.state.selection.main
  if (main.from === saved.from && main.to === saved.to) return true
  codeEscRange.delete(code)
  return false
}

// Returns 'arm' when Escape entered a new block/line selection from a caret (participating
// in the 0.4s double-Escape save-and-read window), 'reset' when Escape canceled an existing
// selection (never arming the exit sequence), or false when nothing matched.
export function escapeSelection(editor: Editor, event: KeyboardEvent): EscapeResult {
  if (editor.view.composing) return false
  if (cancelSelection(editor, event)) return 'reset'

  const target = event.target
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const head = target.selectionStart
    if (head === null) return false
    const from = target.value.slice(0, head).lastIndexOf('\n') + 1
    const end = target.value.indexOf('\n', head)
    const to = end < 0 ? target.value.length : end
    if (from === to) return false
    inputEscOrigin.set(target, { from, to, origin: head })
    target.setSelectionRange(from, to)
    return 'arm'
  }

  const codeHost = target instanceof Element ? target.closest<CodeHost>('.yy-code-editor-host') : null
  const code = codeHost?.codeEditor
  if (code?.view.hasFocus) {
    const head = code.view.state.selection.main.head
    const line = code.view.state.doc.lineAt(head)
    if (line.from < line.to) {
      codeEscRange.set(code, { from: line.from, to: line.to, origin: head })
      code.view.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true })
      return 'arm'
    }
    const blockPos = codeBlockPosFor(editor, codeHost!)
    if (blockPos === null) return false
    const next = BlockSelection.create(editor.state.doc, blockPos, blockPos, null)
    if (!(next instanceof BlockSelection)) return false
    codeBlockOrigin.set(editor, { blockPos, codeOffset: head })
    editor.view.dispatch(editor.state.tr.setSelection(next).scrollIntoView())
    editor.view.focus()
    return 'arm'
  }

  const selected = selectCurrentBlock(editor)
  if (!selected) return false
  if (selected.kind === 'cell' && selected.cellPos !== undefined) {
    cellEscOrigin.set(editor, { cellPos: selected.cellPos, caret: selected.caret })
  }
  return 'arm'
}

// Called before the individual editor keymaps so every kind of selection cancels consistently.
// Only selection/focus changes; no blank paragraph is added.
function cancelSelection(editor: Editor, event: KeyboardEvent): boolean {
  if (editor.view.composing) return false
  const target = event.target
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    const start = target.selectionStart, end = target.selectionEnd
    if (start === null || end === null || start === end) return false
    const saved = inputEscOrigin.get(target)
    inputEscOrigin.delete(target)
    const caret = saved && saved.from === start && saved.to === end ? saved.origin : start
    target.setSelectionRange(caret, caret)
    return true
  }

  const code = target instanceof Element ? target.closest<CodeHost>('.yy-code-editor-host')?.codeEditor : undefined
  if (code?.view.hasFocus) {
    const { ranges, main } = code.view.state.selection
    if (ranges.length > 1) {
      codeEscRange.delete(code)
      simplifySelection(code.view)
      return true
    }
    if (main.empty) return false
    const saved = codeEscRange.get(code)
    codeEscRange.delete(code)
    const anchor = saved && saved.from === main.from && saved.to === main.to
      ? Math.max(0, Math.min(saved.origin, code.view.state.doc.length))
      : main.from
    code.view.dispatch({ selection: { anchor }, scrollIntoView: true })
    return true
  }

  const { doc, selection } = editor.state
  if (selection.empty) return false

  if (selection instanceof BlockSelection) {
    const codeOrigin = codeBlockOrigin.get(editor)
    codeBlockOrigin.delete(editor)
    if (codeOrigin && selection.anchorBlock === codeOrigin.blockPos && selection.headBlock === codeOrigin.blockPos
      && doc.nodeAt(codeOrigin.blockPos)?.type.name === 'codeBlock') {
      const dom = editor.view.nodeDOM(codeOrigin.blockPos)
      const cm = dom instanceof Element ? codeEditorIn(dom) : undefined
      if (cm) {
        const offset = Math.max(0, Math.min(codeOrigin.codeOffset, cm.view.state.doc.length))
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, codeOrigin.blockPos + 1 + offset)))
        cm.setSelection(offset, offset, true)
        return true
      }
    }
    return restoreCaretFromBlockSelection(editor, selection)
  }

  if (selection instanceof CellSelection) {
    const saved = cellEscOrigin.get(editor)
    cellEscOrigin.delete(editor)
    if (saved && selection.$anchorCell.pos === saved.cellPos && selection.$headCell.pos === saved.cellPos) {
      const pos = Math.max(0, Math.min(saved.caret, doc.content.size))
      const $pos = doc.resolve(pos)
      if ($pos.parent.inlineContent) {
        editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, pos)).scrollIntoView())
        editor.view.focus()
        return true
      }
    }
  } else {
    cellEscOrigin.delete(editor)
  }

  // CellSelection starts with the active cell, which can be the last cell in the rectangle.
  const from = Math.min(...selection.ranges.map(range => range.$from.pos))
  const $from = doc.resolve(from)
  let caret: Selection | null = null
  if ($from.parent.inlineContent) caret = TextSelection.create(doc, from)
  else {
    // Enter a selected container at its first text position. For an atomic block, stay at
    // its leading boundary (or the preceding paragraph's end) instead of jumping past it.
    if ($from.nodeAfter && !$from.nodeAfter.isAtom) caret = Selection.findFrom($from, 1, true)
    if (!caret) {
      // Resolving a gap bookmark validates whether this boundary supports a gap cursor.
      const gap = new GapCursor($from).getBookmark().resolve(doc)
      caret = gap instanceof GapCursor ? gap : Selection.findFrom($from, -1, true) ?? Selection.findFrom($from, 1, true)
    }
  }
  if (!caret) return false
  editor.view.dispatch(editor.state.tr.setSelection(caret).scrollIntoView())
  editor.view.focus()
  return true
}
