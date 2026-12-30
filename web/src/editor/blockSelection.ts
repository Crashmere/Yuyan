import { Extension, type Editor } from '@tiptap/core'
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model'
import { closeHistory } from '@tiptap/pm/history'
import { GapCursor } from '@tiptap/pm/gapcursor'
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection, type EditorState, type SelectionBookmark, type Transaction } from '@tiptap/pm/state'
import type { Mappable } from '@tiptap/pm/transform'
import { CellSelection } from '@tiptap/pm/tables'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { codeEditorIn } from '../code/editor'
import { foldedHeadingPositions } from './headingFolds'
import { headingSections } from './sections'

// Structural sub-nodes that cannot stand alone as an independent selected block.
const STRUCTURAL_PARTS = new Set([
  'foldTitle', 'foldContent', 'calloutTitle', 'calloutContent',
  'column', 'tableRow', 'tableCell', 'tableHeader',
])
// Containers whose children are structural slots rather than arbitrary sibling blocks.
const NON_RANGE_CONTAINERS = new Set(['foldBlock', 'callout', 'columns', 'table', 'tableRow'])
const LIST_TYPES = new Set(['bulletList', 'orderedList', 'taskList'])
const LIST_ITEM_TYPES = new Set(['listItem', 'taskItem'])
const ISOLATED_SCOPES = new Set(['tableCell', 'tableHeader', 'column'])

function validBlockAt(doc: PMNode, pos: number): PMNode | null {
  if (!Number.isInteger(pos) || pos < 0 || pos >= doc.content.size) return null
  const node = doc.nodeAt(pos)
  if (!node || node.isInline || node.isText || STRUCTURAL_PARTS.has(node.type.name)) return null
  return node
}

function canonicalBlockPos(doc: PMNode, pos: number): number | null {
  const node = validBlockAt(doc, pos)
  if (!node) return null
  const $pos = doc.resolve(pos)
  // The leading paragraph of a list item carries the bullet/checkbox; select the item itself.
  if (node.type.name === 'paragraph' && $pos.depth > 0 && LIST_ITEM_TYPES.has($pos.parent.type.name) && $pos.index() === 0) {
    return $pos.before($pos.depth)
  }
  return pos
}

function enclosingBlockPos($pos: ResolvedPos): number | null {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d)
    if (node.type.name === 'foldTitle' || node.type.name === 'calloutTitle') {
      return d > 1 ? $pos.before(d - 1) : null
    }
    if (STRUCTURAL_PARTS.has(node.type.name)) continue
    if (node.type.name === 'paragraph' && d > 1 && LIST_ITEM_TYPES.has($pos.node(d - 1).type.name) && $pos.index(d - 1) === 0) {
      return $pos.before(d - 1)
    }
    if (!node.isInline && !node.isText) return $pos.before(d)
  }
  return null
}

function resolveSpan(doc: PMNode, anchorBlock: number, headBlock: number) {
  let aPos = canonicalBlockPos(doc, anchorBlock)
  let hPos = canonicalBlockPos(doc, headBlock)
  if (aPos === null && hPos === null) return null
  if (aPos === null) aPos = hPos!
  if (hPos === null) hPos = aPos
  const aNode = doc.nodeAt(aPos)!, hNode = doc.nodeAt(hPos)!
  const rawFrom = Math.min(aPos, hPos)
  const rawTo = Math.max(aPos + aNode.nodeSize, hPos + hNode.nodeSize)
  const $lo = doc.resolve(rawFrom), $hi = doc.resolve(rawTo)
  let depth = $lo.sharedDepth(rawTo)
  while (depth > 0 && NON_RANGE_CONTAINERS.has($lo.node(depth).type.name)) depth--
  const from = $lo.depth > depth ? $lo.before(depth + 1) : rawFrom
  const to = $hi.depth > depth ? $hi.after(depth + 1) : rawTo
  return { from, to, anchorBlock: aPos, headBlock: hPos }
}

function siblingRangeForDelete(doc: PMNode, from: number, to: number) {
  let curFrom = from, curTo = to
  for (;;) {
    const $from = doc.resolve(curFrom)
    const depth = $from.depth
    if (depth === 0) break
    const parent = $from.node(depth)
    if (LIST_TYPES.has(parent.type.name) && curFrom === $from.start(depth) && curTo === $from.end(depth)) {
      curFrom = $from.before(depth)
      curTo = $from.after(depth)
      continue
    }
    break
  }
  return { from: curFrom, to: curTo }
}

function deleteBlockRange(tr: Transaction, from: number, to: number) {
  const target = siblingRangeForDelete(tr.doc, from, to)
  const $from = tr.doc.resolve(target.from)
  const parent = $from.parent
  const parentStart = $from.start()
  const remaining = parent.content.cut(0, target.from - parentStart).append(parent.content.cut(target.to - parentStart))
  if (parent.type.validContent(remaining)) {
    tr.delete(target.from, target.to)
    const pos = Math.min(target.from, tr.doc.content.size)
    const $pos = tr.doc.resolve(pos)
    // Prefer the block that shifted into this slot; when removing the last sibling, land on the preceding one.
    const preferNext = pos < parentStart + remaining.size
    const caret = Selection.near($pos, preferNext ? 1 : -1)
    tr.setSelection(caret)
  } else {
    const paragraph = tr.doc.type.schema.nodes.paragraph.create()
    tr.replaceWith(target.from, target.to, paragraph)
    tr.setSelection(TextSelection.create(tr.doc, target.from + 1))
  }
}

export class BlockSelection extends Selection {
  readonly visible = false

  private constructor(
    doc: PMNode,
    from: number,
    to: number,
    readonly anchorBlock: number,
    readonly headBlock: number,
    readonly originCaret: number | null,
  ) {
    const backward = headBlock < anchorBlock
    super(doc.resolve(backward ? to : from), doc.resolve(backward ? from : to))
  }

  static create(doc: PMNode, anchorBlock: number, headBlock = anchorBlock, originCaret: number | null = null): Selection {
    const span = resolveSpan(doc, anchorBlock, headBlock)
    if (!span) {
      const clamped = Math.max(0, Math.min(originCaret ?? anchorBlock, doc.content.size))
      return Selection.near(doc.resolve(clamped))
    }
    return new BlockSelection(doc, span.from, span.to, span.anchorBlock, span.headBlock, originCaret)
  }

  selectedBlocks(): { node: PMNode; pos: number }[] {
    const blocks: { node: PMNode; pos: number }[] = []
    const parent = this.$from.parent
    const parentStart = this.$from.start()
    parent.forEach((node, offset) => {
      const pos = parentStart + offset
      if (pos >= this.from && pos + node.nodeSize <= this.to) blocks.push({ node, pos })
    })
    return blocks
  }

  eq(other: Selection): boolean {
    return other instanceof BlockSelection
      && other.from === this.from
      && other.to === this.to
      && other.anchorBlock === this.anchorBlock
      && other.headBlock === this.headBlock
  }

  map(doc: PMNode, mapping: Mappable): Selection {
    return this.getBookmark().map(mapping).resolve(doc)
  }

  content(): Slice {
    const fragment = this.$from.doc.slice(this.from, this.to).content
    const parent = this.$from.parent
    if (LIST_TYPES.has(parent.type.name)) {
      return new Slice(Fragment.from(parent.copy(fragment)), 0, 0)
    }
    return new Slice(fragment, 0, 0)
  }

  replace(tr: Transaction, content: Slice = Slice.empty): void {
    if (!content.size) {
      deleteBlockRange(tr, this.from, this.to)
      return
    }
    const $from = tr.doc.resolve(this.from)
    const parent = $from.parent
    const startIndex = $from.index()
    const endIndex = tr.doc.resolve(this.to).index()
    if (LIST_TYPES.has(parent.type.name) && content.content.childCount === 1 && content.content.firstChild!.type.name === parent.type.name) {
      const items = content.content.firstChild!.content
      if (parent.canReplace(startIndex, endIndex, items)) {
        tr.replaceWith(this.from, this.to, items)
        tr.setSelection(Selection.near(tr.doc.resolve(Math.min(this.from + items.size, tr.doc.content.size)), -1))
        return
      }
    }
    if (content.openStart === 0 && content.openEnd === 0 && content.content.childCount > 0 && parent.canReplace(startIndex, endIndex, content.content)) {
      tr.replaceWith(this.from, this.to, content.content)
      tr.setSelection(Selection.near(tr.doc.resolve(Math.min(this.from + content.content.size, tr.doc.content.size)), -1))
      return
    }
    super.replace(tr, content)
  }

  replaceWith(tr: Transaction, node: PMNode): void {
    this.replace(tr, new Slice(Fragment.from(node), 0, 0))
  }

  toJSON() {
    return { type: 'yuyan-blocks', anchorBlock: this.anchorBlock, headBlock: this.headBlock, originCaret: this.originCaret }
  }

  static fromJSON(doc: PMNode, value: { anchorBlock: number; headBlock: number; originCaret?: number | null }): Selection {
    return BlockSelection.create(doc, value.anchorBlock, value.headBlock, value.originCaret ?? null)
  }

  getBookmark(): SelectionBookmark {
    const doc = this.$from.doc
    const aNode = doc.nodeAt(this.anchorBlock)
    const hNode = doc.nodeAt(this.headBlock)
    return new BlockBookmark(
      this.anchorBlock,
      this.headBlock,
      aNode && aNode.nodeSize > 1 ? this.anchorBlock + 1 : this.anchorBlock,
      hNode && hNode.nodeSize > 1 ? this.headBlock + 1 : this.headBlock,
      this.from,
      this.originCaret,
    )
  }
}

class BlockBookmark implements SelectionBookmark {
  constructor(
    readonly anchorBlock: number,
    readonly headBlock: number,
    readonly anchorProbe: number,
    readonly headProbe: number,
    readonly from: number,
    readonly originCaret: number | null,
    readonly deleted = false,
  ) {}

  map(mapping: Mappable): BlockBookmark {
    const aProbe = mapping.mapResult(this.anchorProbe, 1)
    const hProbe = mapping.mapResult(this.headProbe, 1)
    const aPos = mapping.map(this.anchorBlock, 1)
    const hPos = mapping.map(this.headBlock, 1)
    const from = mapping.map(this.from, 1)
    const origin = this.originCaret === null ? null : mapping.map(this.originCaret, 1)
    return new BlockBookmark(aPos, hPos, aProbe.pos, hProbe.pos, from, origin, this.deleted || (aProbe.deleted && hProbe.deleted))
  }

  resolve(doc: PMNode): Selection {
    const clampedFrom = Math.max(0, Math.min(this.from, doc.content.size))
    if (this.deleted) return Selection.near(doc.resolve(clampedFrom))
    const resolveOne = (mappedPos: number, mappedProbe: number): number | null => {
      const direct = canonicalBlockPos(doc, mappedPos)
      if (direct !== null) return direct
      const probe = Math.max(0, Math.min(mappedProbe, doc.content.size))
      const directProbe = canonicalBlockPos(doc, probe)
      if (directProbe !== null) return directProbe
      return enclosingBlockPos(doc.resolve(probe))
    }
    const anchor = resolveOne(this.anchorBlock, this.anchorProbe)
    const head = resolveOne(this.headBlock, this.headProbe)
    if (anchor === null && head === null) return Selection.near(doc.resolve(clampedFrom))
    const origin = this.originCaret === null ? null : Math.max(0, Math.min(this.originCaret, doc.content.size))
    return BlockSelection.create(doc, anchor ?? head!, head ?? anchor!, origin)
  }
}

Selection.jsonID('yuyan-blocks', BlockSelection)

function scopeContainer($pos: ResolvedPos): { node: PMNode; start: number } {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d)
    if (ISOLATED_SCOPES.has(node.type.name)) return { node, start: $pos.start(d) }
  }
  return { node: $pos.doc, start: 0 }
}

function foldedRanges(state: EditorState): { body: number; end: number }[] {
  const folded = foldedHeadingPositions(state)
  if (!folded.size) return []
  return headingSections(state.doc)
    .filter(section => folded.has(section.pos) && section.body < section.end)
    .map(section => ({ body: section.body, end: section.end }))
}

function walkNavigableBlocks(state: EditorState, scope: { node: PMNode; start: number }): number[] {
  const out: number[] = []
  const hidden = foldedRanges(state)
  const isHidden = (pos: number) => hidden.some(range => pos >= range.body && pos < range.end)

  const visit = (container: PMNode, contentStart: number) => {
    container.forEach((node, offset) => {
      const pos = contentStart + offset
      if (isHidden(pos)) return
      const name = node.type.name
      if (LIST_TYPES.has(name)) {
        visit(node, pos + 1)
        return
      }
      if (LIST_ITEM_TYPES.has(name)) {
        out.push(pos)
        node.forEach((child, childOffset, index) => {
          if (index === 0 && child.type.name === 'paragraph') return
          const childPos = pos + 1 + childOffset
          if (LIST_TYPES.has(child.type.name)) visit(child, childPos + 1)
          else if (!STRUCTURAL_PARTS.has(child.type.name)) out.push(childPos)
        })
        return
      }
      if (name === 'blockquote' || name === 'highlightBlock') {
        visit(node, pos + 1)
        return
      }
      if (name === 'foldBlock') {
        out.push(pos)
        if (!node.attrs.collapsed && node.childCount >= 2) {
          const contentOffset = node.firstChild!.nodeSize
          visit(node.child(1), pos + 1 + contentOffset + 1)
        }
        return
      }
      if (name === 'callout') {
        out.push(pos)
        if (node.attrs.fold !== '-' && node.childCount >= 2) {
          const contentOffset = node.firstChild!.nodeSize
          visit(node.child(1), pos + 1 + contentOffset + 1)
        }
        return
      }
      if (!STRUCTURAL_PARTS.has(name)) out.push(pos)
    })
  }

  visit(scope.node, scope.start)
  return out
}

function stepBlockSelection(view: EditorView, direction: -1 | 1, extend: boolean): boolean {
  const { state } = view
  const { doc, selection } = state
  if (!(selection instanceof BlockSelection)) return false
  const scope = scopeContainer(doc.resolve(selection.anchorBlock))
  const list = walkNavigableBlocks(state, scope)
  if (!list.length) return true

  let idx = list.indexOf(selection.headBlock)
  if (idx < 0) {
    // Head may be a container lifted by cross-level selection; locate nearest boundary.
    idx = direction > 0
      ? list.findLastIndex(pos => pos < selection.to)
      : list.findIndex(pos => pos >= selection.from)
  }
  if (idx < 0) return true

  if (!extend) {
    const nextIdx = idx + direction
    if (nextIdx < 0 || nextIdx >= list.length) return true
    const nextPos = list[nextIdx]
    const next = BlockSelection.create(doc, nextPos, nextPos, null)
    view.dispatch(state.tr.setSelection(next).scrollIntoView())
    return true
  }

  // Extending selection: skip descendants already contained inside the current selection span.
  let nextIdx = idx + direction
  const expandingAway = direction > 0 ? selection.headBlock >= selection.anchorBlock : selection.headBlock <= selection.anchorBlock
  while (nextIdx >= 0 && nextIdx < list.length) {
    const pos = list[nextIdx]
    const node = doc.nodeAt(pos)
    if (!node) { nextIdx += direction; continue }
    const end = pos + node.nodeSize
    if (expandingAway && pos >= selection.from && end <= selection.to) {
      nextIdx += direction
      continue
    }
    // When expanding backward into a nested list item whose outer sibling is at anchor's depth,
    // snap to the outer sibling if anchor is outside it so Shift+Up/Down stays symmetric.
    let targetPos = pos
    if (expandingAway) {
      const $pos = doc.resolve(pos), $anchor = doc.resolve(selection.anchorBlock)
      if ($pos.depth > $anchor.depth) {
        const outerPos = $pos.before($anchor.depth + 1)
        const outerNode = doc.nodeAt(outerPos)
        if (outerNode && (selection.anchorBlock < outerPos || selection.anchorBlock >= outerPos + outerNode.nodeSize)) {
          targetPos = canonicalBlockPos(doc, outerPos) ?? outerPos
        }
      }
    }
    const next = BlockSelection.create(doc, selection.anchorBlock, targetPos, selection.originCaret)
    if (!next.eq(selection)) {
      view.dispatch(state.tr.setSelection(next).scrollIntoView())
      return true
    }
    nextIdx += direction
  }
  return true
}

function caretAtBlockEdge(doc: PMNode, pos: number, edge: 'start' | 'end'): Selection | null {
  const node = doc.nodeAt(pos)
  if (!node) return null
  if (node.isTextblock) {
    return TextSelection.create(doc, edge === 'start' ? pos + 1 : pos + node.nodeSize - 1)
  }
  if (!node.isAtom && !node.isLeaf) {
    const inside = Selection.findFrom(doc.resolve(edge === 'start' ? pos + 1 : pos + node.nodeSize - 1), edge === 'start' ? 1 : -1, true)
    if (inside && inside.from >= pos && inside.to <= pos + node.nodeSize) return inside
  }
  const boundary = doc.resolve(edge === 'start' ? pos : pos + node.nodeSize)
  const gap = new GapCursor(boundary).getBookmark().resolve(doc)
  if (gap instanceof GapCursor) return gap
  return Selection.findFrom(boundary, edge === 'start' ? -1 : 1, true)
    ?? Selection.findFrom(boundary, edge === 'start' ? 1 : -1, true)
}

export function enterBlockSelection(editor: Editor, selection: BlockSelection, mode: 'start' | 'end' | 'enter'): boolean {
  const { doc } = editor.state
  const blocks = selection.selectedBlocks()
  if (!blocks.length) return false
  const target = mode === 'end' ? blocks.at(-1)! : blocks[0]

  if (mode === 'enter' && blocks.length === 1 && target.node.type.name === 'codeBlock') {
    const dom = editor.view.nodeDOM(target.pos)
    const code = dom instanceof Element ? codeEditorIn(dom) : undefined
    if (code) {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, target.pos + 1)))
      code.setSelection(0, 0, true)
      return true
    }
  }

  if (mode === 'enter' && blocks.length === 1 && (target.node.isAtom || target.node.isLeaf || target.node.type.name === 'horizontalRule')) {
    const afterPos = target.pos + target.node.nodeSize
    const $after = doc.resolve(afterPos)
    const nextNode = $after.nodeAfter
    if (nextNode?.type.name === 'paragraph' && !nextNode.content.size) {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, afterPos + 1)).scrollIntoView())
      editor.view.focus()
      return true
    }
    const paragraph = editor.state.schema.nodes.paragraph.create()
    if ($after.parent.canReplaceWith($after.index(), $after.index(), paragraph.type)) {
      const tr = closeHistory(editor.state.tr.insert(afterPos, paragraph))
      tr.setSelection(TextSelection.create(tr.doc, afterPos + 1)).scrollIntoView()
      editor.view.dispatch(tr)
      editor.view.focus()
      return true
    }
  }

  const edge = mode === 'start' ? 'start' : 'end'
  const caret = caretAtBlockEdge(doc, target.pos, edge)
  if (!caret) return false
  editor.view.dispatch(editor.state.tr.setSelection(caret).scrollIntoView())
  editor.view.focus()
  return true
}

export function restoreCaretFromBlockSelection(editor: Editor, selection: BlockSelection): boolean {
  const { doc } = editor.state
  if (selection.originCaret !== null) {
    const pos = Math.max(0, Math.min(selection.originCaret, doc.content.size))
    const $pos = doc.resolve(pos)
    if ($pos.parent.inlineContent) {
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(doc, pos)).scrollIntoView())
      editor.view.focus()
      return true
    }
    const gap = new GapCursor($pos).getBookmark().resolve(doc)
    if (gap instanceof GapCursor) {
      editor.view.dispatch(editor.state.tr.setSelection(gap).scrollIntoView())
      editor.view.focus()
      return true
    }
  }
  return enterBlockSelection(editor, selection, 'start')
}

export function selectCurrentBlock(editor: Editor): { kind: 'block' | 'cell'; cellPos?: number; caret: number } | null {
  const { doc, selection } = editor.state
  if (!editor.view.hasFocus() || !selection.empty) return null
  const $pos = selection.$head

  // Inside a table cell: single-block cells select the whole cell (CellSelection);
  // multi-block cells select the current inner block.
  for (let d = $pos.depth; d > 0; d--) {
    const role = $pos.node(d).type.spec.tableRole
    if (role === 'cell' || role === 'header_cell') {
      const cell = $pos.node(d)
      if (cell.childCount === 1 && $pos.depth === d + 1 && $pos.parent.isTextblock) {
        const cellPos = $pos.before(d)
        editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(doc, cellPos)).scrollIntoView())
        return { kind: 'cell', cellPos, caret: selection.head }
      }
      break
    }
  }

  let blockPos = enclosingBlockPos($pos)
  if (blockPos === null) {
    // GapCursor or block-boundary caret: prefer the immediately following block, else preceding.
    const after = $pos.nodeAfter
    if (after && !after.isInline && !STRUCTURAL_PARTS.has(after.type.name)) blockPos = $pos.pos
    else {
      const before = $pos.nodeBefore
      if (before && !before.isInline && !STRUCTURAL_PARTS.has(before.type.name)) blockPos = $pos.pos - before.nodeSize
    }
  }
  if (blockPos === null) return null

  const next = BlockSelection.create(doc, blockPos, blockPos, selection.head)
  if (!(next instanceof BlockSelection)) return null
  editor.view.dispatch(editor.state.tr.setSelection(next).scrollIntoView())
  return { kind: 'block', caret: selection.head }
}

export function moveBlocks(editor: Editor, direction: -1 | 1): boolean {
  const { state } = editor
  const { doc, selection } = state
  let from: number, to: number
  if (selection instanceof BlockSelection) {
    from = selection.from
    to = selection.to
  } else if (selection instanceof TextSelection) {
    const a = enclosingBlockPos(selection.$from)
    const b = enclosingBlockPos(selection.$to)
    if (a === null || b === null) return false
    const span = resolveSpan(doc, a, b)
    if (!span) return false
    from = span.from
    to = span.to
  } else if (selection instanceof NodeSelection && !selection.node.isInline) {
    from = selection.from
    to = selection.to
  } else {
    return false
  }

  const $from = doc.resolve(from), $to = doc.resolve(to)
  if (!$from.sameParent($to)) return false
  const parent = $from.parent
  if (NON_RANGE_CONTAINERS.has(parent.type.name)) return false
  const startIndex = $from.index(), endIndex = $to.index()
  if (direction < 0 && startIndex === 0) return true
  if (direction > 0 && endIndex >= parent.childCount) return true

  const parentStart = $from.start()
  const moved = parent.content.cut(from - parentStart, to - parentStart)
  let tr: Transaction
  let delta: number
  if (direction < 0) {
    const prev = parent.child(startIndex - 1)
    const prevPos = from - prev.nodeSize
    const replacement = moved.append(Fragment.from(prev))
    if (!parent.canReplace(startIndex - 1, endIndex, replacement)) return true
    tr = closeHistory(state.tr.replaceWith(prevPos, to, replacement))
    delta = -prev.nodeSize
  } else {
    const next = parent.child(endIndex)
    const nextEnd = to + next.nodeSize
    const replacement = Fragment.from(next).append(moved)
    if (!parent.canReplace(startIndex, endIndex + 1, replacement)) return true
    tr = closeHistory(state.tr.replaceWith(from, nextEnd, replacement))
    delta = next.nodeSize
  }

  if (selection instanceof BlockSelection) {
    tr.setSelection(BlockSelection.create(
      tr.doc,
      selection.anchorBlock + delta,
      selection.headBlock + delta,
      selection.originCaret === null ? null : selection.originCaret + delta,
    ))
  } else if (selection instanceof TextSelection) {
    tr.setSelection(TextSelection.create(tr.doc, selection.anchor + delta, selection.head + delta))
  } else if (selection instanceof NodeSelection) {
    tr.setSelection(NodeSelection.create(tr.doc, selection.from + delta))
  }
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.dispatch(closeHistory(editor.state.tr))
  return true
}

const blockSelectionKey = new PluginKey('blockSelection')

export const BlockSelectionExtension = Extension.create({
  name: 'blockSelection',
  priority: 1100,

  addProseMirrorPlugins() {
    const editor = this.editor
    return [new Plugin({
      key: blockSelectionKey,
      props: {
        createSelectionBetween(view, $anchor, $head) {
          const current = view.state.selection
          return current instanceof BlockSelection
            && current.$anchor.doc === $anchor.doc
            && current.anchor === $anchor.pos
            && current.head === $head.pos
            ? current : null
        },
        decorations(state) {
          const selection = state.selection
          if (!(selection instanceof BlockSelection)) return null
          return DecorationSet.create(state.doc, selection.selectedBlocks().map(({ node, pos }) =>
            Decoration.node(pos, pos + node.nodeSize, { class: 'yy-block-selected' }),
          ))
        },
        handleTextInput(view) {
          return view.state.selection instanceof BlockSelection
        },
        handleDOMEvents: {
          beforeinput(view, event) {
            if (!(view.state.selection instanceof BlockSelection)) return false
            const type = event.inputType
            if (type && type.startsWith('insert') && type !== 'insertFromPaste' && type !== 'insertFromDrop') {
              event.preventDefault()
              return true
            }
            return false
          },
          compositionstart(view, event) {
            if (!(view.state.selection instanceof BlockSelection)) return false
            event.preventDefault()
            return true
          },
        },
        handleKeyDown(view, event) {
          if (!view.editable) return false
          const selection = view.state.selection
          if (selection instanceof BlockSelection && !event.metaKey && !event.ctrlKey && !event.altKey
            && (event.isComposing || view.composing || event.key === 'Process' || event.key === 'Dead')) {
            event.preventDefault()
            return true
          }
          if (view.composing || event.isComposing) return false

          // Alt/Option + Shift + ArrowUp / ArrowDown moves the selected or current block(s).
          if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey
            && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            if (moveBlocks(editor, event.key === 'ArrowUp' ? -1 : 1)) {
              event.preventDefault()
              return true
            }
            return false
          }

          if (!(selection instanceof BlockSelection)) return false

          // Allow modifier shortcuts (Cmd/Ctrl + C/X/V/Z/A/B/..., Alt + L, etc.) to proceed.
          if (event.metaKey || event.ctrlKey || event.altKey) return false

          if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
            event.preventDefault()
            return stepBlockSelection(view, event.key === 'ArrowUp' ? -1 : 1, event.shiftKey)
          }
          if (!event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            return enterBlockSelection(editor, selection, event.key === 'ArrowLeft' ? 'start' : 'end')
          }
          if (!event.shiftKey && event.key === 'Enter') {
            event.preventDefault()
            return enterBlockSelection(editor, selection, 'enter')
          }
          if (!event.shiftKey && (event.key === 'Backspace' || event.key === 'Delete')) {
            event.preventDefault()
            const tr = closeHistory(view.state.tr)
            selection.replace(tr, Slice.empty)
            view.dispatch(tr.scrollIntoView())
            view.dispatch(closeHistory(view.state.tr))
            return true
          }
          if (event.key === 'Tab') {
            event.preventDefault()
            const blocks = selection.selectedBlocks()
            const allListItems = blocks.length > 0 && blocks.every(b => LIST_ITEM_TYPES.has(b.node.type.name))
            if (allListItems) {
              const type = blocks[0].node.type.name as 'listItem' | 'taskItem'
              if (event.shiftKey) editor.commands.liftListItem(type)
              else editor.commands.sinkListItem(type)
            }
            return true
          }
          // Protect selected blocks from accidental overwrite by printable keys or IME start.
          if (event.key.length === 1 || event.key === 'Process' || event.key === 'Dead') {
            event.preventDefault()
            return true
          }
          return false
        },
      },
    })]
  },
})
