import type { Extensions } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import CodeBlock from '@tiptap/extension-code-block'
import FileHandler from '@tiptap/extension-file-handler'
import { BlockMath, InlineMath } from '@tiptap/extension-mathematics'
import { Dropcursor, Gapcursor, Placeholder, TrailingNode, UndoRedo } from '@tiptap/extensions'
import { Callout } from '../schema/callout'
import { withTitles } from '../schema/codeBlock'
import { schemaExtensions, YuyanImage, YuyanTable } from '../schema/extensions'
import { assetURL, unassetURL } from '../shared/api'
import { CalloutKeys } from './calloutKeys'
import { openCollapsedCode } from './codeBlocks'
import type { EditorUi } from './context'
import { ImageSizeStore } from './images'
import { ImageKeys } from './imageKeys'
import { ImageMultiSelect } from './imageSelection'
import { ImageBreaks } from './imageBreaks'
import { BlockSpaces } from './blockSpaces'
import { MarkdownShortcuts } from './inputRules'
import { codeNodeView } from './codeNodeView'
import { MarkdownPaste } from './markdownPaste'
import { Search } from './search'
import { SlashCommand } from './slash'
import { DocumentLinks } from './documentLinks'
import { BlockSelectionExtension } from './blockSelection'
import { ExpandSelection } from './expandSelection'
import { HeadingFolds } from './headingFolds'
import { fixColumnWidths, followColumnBorder, FramedTableView, TableShape } from './tables'
import { resizeHitWidth, rowResizing, withResizeDelay } from './tableResize'
import { tableControls } from './tableControls'
import { UiShortcuts } from './uiShortcuts'
import { insertFiles, UploadPlaceholders } from './uploads'
import CalloutView from './views/CalloutView.vue'
import { Attachment } from '../schema/attachment'
import { Drawing } from '../schema/drawing'
import { Calendar } from '../schema/calendar'
import CalendarView from './views/CalendarView.vue'
import DrawingView from './views/DrawingView.vue'
import AttachmentView from './views/AttachmentView.vue'
import ImageView from './views/ImageView.vue'
import ImageBoardView from './views/ImageBoardView.vue'
import { ImageBoard } from '../schema/imageBoard'
import { managedNodeView } from './managedNodeView'
import { FormatPainter } from './formatPainter'
import { Columns } from '../schema/columns'
import { columnsView } from './columns'
import { FoldBlock } from '../schema/blockContainers'
import { BlockContainers, foldBlockView } from './blockContainers'

export const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']

export function editorExtensions(ui: EditorUi, foldKey?: string, drawingRevision: () => number = () => 0): Extensions {
  const onMathClick = (_node: PMNode, pos: number) => ui.openMath(pos)
  return [
    ...schemaExtensions({
      calendar: Calendar.extend({
        addNodeView() { return props => managedNodeView(VueNodeViewRenderer(CalendarView)(props)) },
      }),
      drawing: Drawing.extend({
        addOptions() { return { ...this.parent?.(), draftScope: () => `${foldKey}:${drawingRevision()}` } },
        addNodeView() { return props => managedNodeView(VueNodeViewRenderer(DrawingView)(props)) },
      }).configure({ resolveSrc: assetURL, unresolveSrc: unassetURL }),
      attachment: Attachment.extend({ addNodeView() { return VueNodeViewRenderer(AttachmentView) } }).configure({ resolveSrc: assetURL, unresolveSrc: unassetURL }),
      columns: Columns.extend({ addNodeView() { return columnsView } }),
      foldBlock: FoldBlock.extend({ addNodeView() { return foldBlockView } }),
      imageBoard: ImageBoard.extend({
        addOptions() { return { ui } },
        addNodeView() { return props => managedNodeView(VueNodeViewRenderer(ImageBoardView)(props)) },
      }),
      codeBlock: withTitles(CodeBlock)
        .extend({
          addNodeView() {
            return codeNodeView
          },
          addProseMirrorPlugins() {
            return [...(this.parent?.() ?? []), openCollapsedCode]
          },
        })
        .configure({ defaultLanguage: null, enableTabIndentation: true, tabSize: 4 }),
      // Column and row borders drag to resize; fixColumnWidths runs before prosemirror-tables' own
      // column resizing (tables.ts). Wide tables sit in the same frame as on reading pages.
      table: YuyanTable.extend({
        addProseMirrorPlugins() {
          return [fixColumnWidths, followColumnBorder, rowResizing(), tableControls(), ...(this.parent?.() ?? []).map(withResizeDelay)]
        },
      }).configure({ resizable: true, handleWidth: resizeHitWidth, View: FramedTableView }),
      // Until <EditorContent> mounts, Tiptap's Vue node views return nothing and the document is
      // first rendered, detached, from toDOM; lazy images there never start downloading originals.
      image: YuyanImage.extend({
        addNodeView() {
          return VueNodeViewRenderer(ImageView)
        },
      }).configure({ resolveSrc: assetURL, unresolveSrc: unassetURL, HTMLAttributes: { loading: 'lazy' } }),
      inlineMath: InlineMath.configure({ katexOptions: { throwOnError: false }, onClick: onMathClick }),
      blockMath: BlockMath.configure({ katexOptions: { throwOnError: false }, onClick: onMathClick }),
      callout: Callout.extend({
        addNodeView() {
          return VueNodeViewRenderer(CalloutView)
        },
      }),
    }),
    UndoRedo,
    Dropcursor.configure({ width: 2, color: '#00b96b' }),
    Gapcursor,
    TrailingNode,
    Placeholder.configure({
      placeholder: ({ node }) => (node.type.name === 'heading' ? '标题' : '输入 / 插入内容，也可以直接用 Markdown 语法'),
    }),
    FileHandler.configure({
      consumePasteEvent: true,

      onPaste: (editor, files) => insertFiles(editor, files),
      onDrop: (editor, files, pos) => insertFiles(editor, files, pos),
    }),
    UploadPlaceholders,
    ImageSizeStore,
    ImageKeys,
    ImageMultiSelect,
    ImageBreaks,
    BlockSpaces,
    SlashCommand.configure({ ui }),
    DocumentLinks,
    MarkdownShortcuts.configure({ editMath: (_editor, pos) => ui.openMath(pos, true) }),
    MarkdownPaste,
    CalloutKeys,
    BlockContainers,
    Search,
    TableShape,
    BlockSelectionExtension,
    ExpandSelection,
    HeadingFolds.configure({ key: foldKey }),
    FormatPainter,
    UiShortcuts.configure({ openFind: ui.openFind }),
  ]
}
