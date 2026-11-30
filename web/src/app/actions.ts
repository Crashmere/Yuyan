import { shallowRef } from 'vue'
import { ArrowDown, ArrowUp, BookPlus, ClipboardCopy, Download, FilePlus, FolderInput, FolderOutput, FolderPlus, History, PencilLine, SquarePen, Trash2, PanelsTopLeft } from 'lucide-vue-next'
import { api, base, errorMessage, type Book, type BookGroup, type TreeNode, type Doc } from '../shared/api'
import { chooseTemplate, saveTemplate } from '../shared/templates'
import { copyText } from '../shared/clipboard'
import { deferred } from '../shared/deferred'
import { confirm, prompt } from '../ui/dialog'
import type { MenuEntry } from '../ui/menu'
import { toast } from '../ui/toast'
import { router } from './router'
import * as store from './store'

// User-facing operations shared by the tree, the document page and the knowledge base page.
// Each one asks for confirmation or input where needed and reports failures as toasts.

async function attempt(work: () => Promise<void>, failure: string) {
  try {
    await work()
  } catch (e) {
    toast(`${failure}：${errorMessage(e)}`, 'error')
  }
}

export function newDoc(bookId: number, parentId: number | null) {
  return attempt(async () => {
    const doc = await store.createDoc(bookId, parentId)
    await router.push(`/docs/${doc.id}/edit`)
  }, '新建文档失败')
}

export function newGroup(bookId: number, parentId: number | null) {
  return attempt(async () => {
    const title = await prompt({ title: '新建分组', placeholder: '分组名称', confirmText: '新建' })
    if (title) await store.createDoc(bookId, parentId, 'group', title)
  }, '新建分组失败')
}

export function newFromTemplate(bookId: number, parentId: number | null) {
  return attempt(async () => {
    const template = await chooseTemplate('create')
    if (!template) return
    const title = template.generatedTitle?.trim() || template.name
    const doc = await store.createDoc(bookId, parentId, 'doc', title, template.content)
    await router.push(`/docs/${doc.id}/edit`)
  }, '从模板新建失败')
}

export function saveDocTemplate(id: number) {
  return attempt(async () => {
    if (store.editing.value?.docId === id && !await store.editing.value.flush()) return
    const doc = await api<Doc>(`docs/${id}`)
    await saveTemplate(doc.content, 'document', doc.title)
  }, '保存模板失败')
}

export function bookCreateMenu(bookId: number): MenuEntry[] {
  return [
    { label: '新建文档', icon: FilePlus, run: () => newDoc(bookId, null) },
    { label: '从模板新建', icon: PanelsTopLeft, run: () => newFromTemplate(bookId, null) },
    { label: '新建分组', icon: FolderPlus, run: () => newGroup(bookId, null) },
  ]
}

export function renameDoc(bookId: number, node: { id: number; title: string; kind: string }) {
  return attempt(async () => {
    const title = await prompt({ title: node.kind === 'group' ? '重命名分组' : '重命名文档', value: node.title, confirmText: '保存' })
    if (title && title !== node.title) await store.renameDoc(bookId, node.id, title)
  }, '重命名失败')
}

export function deleteDoc(bookId: number, node: TreeNode) {
  return attempt(async () => {
    const children = node.children?.length ? '连同它下面的内容一起' : ''
    const ok = await confirm({
      title: `删除“${node.title}”？`,
      message: `${children}移到回收站，可以在回收站恢复。`,
      confirmText: '删除',
      danger: true,
    })
    if (!ok) return
    const current = store.state.docId
    const inside = current != null && store.contains(node, current)
    const parent = store.locate(bookId, node.id)?.parent
    const destination = parent ? `/docs/${parent.id}` : `/books/${bookId}`
    // Finish and unmount the affected editor before deleting its document. Otherwise its
    // route guard would try to save/snapshot a document that has already been trashed.
    const editor = store.editing.value
    if (editor && store.contains(node, editor.docId)) {
      if (!await editor.flush()) throw new Error('当前文档尚未保存，请处理保存问题后重试')
      if (await router.replace(`/docs/${editor.docId}`)) return
    }
    const route = router.currentRoute.value
    const refreshed = await store.deleteDoc(bookId, node.id)
    toast(`已移到回收站${refreshed ? '' : '，请刷新页面以更新目录'}`, 'success')
    if (inside && router.currentRoute.value === route && route.path !== destination) await router.replace(destination)
  }, '删除失败')
}

export function copyDocLink(id: number) {
  return attempt(async () => {
    const ok = await copyText(new URL(`${base}docs/${id}`, location.origin).href)
    toast(ok ? '链接已复制' : '复制失败，请手动复制地址栏中的链接', ok ? 'success' : 'error')
  }, '复制失败')
}

export function dissolveGroup(bookId: number, node: TreeNode) {
  return attempt(async () => {
    if (node.kind !== 'group') return
    if (!await confirm({ title: `解散分组“${node.title}”？`, message: '组内文档和子分组会按原顺序移到该分组所在的位置，内部层级保留。只有这个分组移入回收站。', confirmText: '解散分组' })) return
    const route = router.currentRoute.value
    const refreshed = await store.dissolveGroup(bookId, node)
    toast(`分组已解散，内容已移到同级${refreshed ? '' : '，请刷新页面以更新目录'}`, 'success')
    if (store.state.docId === node.id && router.currentRoute.value === route) await router.replace(node.parentId ? `/docs/${node.parentId}` : `/books/${bookId}`)
  }, '解散分组失败')
}

const extractingGroups = new Set<number>()

export function extractGroup(bookId: number, node: TreeNode) {
  if (node.kind !== 'group' || extractingGroups.has(node.id)) return
  extractingGroups.add(node.id)
  return attempt(async () => {
    try {
      if (!await confirm({ title: `将“${node.title}”提取为知识库？`, message: '将以分组名新建知识库，组内文档和子分组按原顺序移到新库根目录，内部层级保留。新库与原知识库归在同一首页分组，原目录分组移入回收站。', confirmText: '提取为知识库' })) return
      // Finish the editor before switching books. A failed save leaves the structure untouched.
      const editor = store.editing.value
      if (editor) {
        if (!await editor.flush()) throw new Error('当前文档尚未保存，请处理保存问题后重试')
        if (await router.replace(`/docs/${editor.docId}`)) return
      }
      const route = router.currentRoute.value
      const { book, refreshed } = await store.loading(store.extractGroup(bookId, node))
      toast(`已提取为知识库“${book.name}”${refreshed ? '' : '，请刷新页面以更新目录'}`, 'success')
      if (router.currentRoute.value === route) await router.push(`/books/${book.id}`)
    } finally {
      extractingGroups.delete(node.id)
    }
  }, '提取知识库失败')
}

export interface MoveRequest {
  bookId: number
  node: TreeNode
  nodes?: TreeNode[]
  count?: number
  action?: 'copy' | 'move'
  resolve: (target: { bookId: number; parentId: number | null } | null) => void
}

export const moveRequest = shallowRef<MoveRequest | null>(null)
export const moveDialog = deferred(() => import('./tree/MoveDialog.vue'))

// Asks where to move or copy documents (MoveDialog); null when cancelled.
export function chooseDestination(request: Omit<MoveRequest, 'resolve'>) {
  return new Promise<{ bookId: number; parentId: number | null } | null>((resolve) => {
    moveRequest.value = { ...request, resolve }
    moveDialog.load().catch(() => {
      if (moveRequest.value?.resolve !== resolve) return
      moveRequest.value = null
      resolve(null)
    })
  })
}

export const receiveDocsRequest = shallowRef<Book | null>(null)
export const bookToGroupRequest = shallowRef<{ book: Book; resolve: (input: store.BookToGroupInput | null) => void } | null>(null)
const convertingBooks = new Set<number>()

export function bookToGroup(book: Book) {
  if (convertingBooks.has(book.id) || bookToGroupRequest.value) return
  convertingBooks.add(book.id)
  return attempt(async () => {
    try {
      const input = await new Promise<store.BookToGroupInput | null>((resolve) => {
        bookToGroupRequest.value = { book, resolve }
      })
      if (!input) return
      const editor = store.editing.value
      if (editor) {
        if (!await editor.flush()) throw new Error('当前文档尚未保存，请处理保存问题后重试')
        if (await router.replace(`/docs/${editor.docId}`)) return
      }
      const route = router.currentRoute.value
      const { group, refreshed } = await store.loading(store.bookToGroup(book.id, input))
      toast(`已转为分组“${group.title}”${refreshed ? '' : '，请刷新页面以更新目录'}`, 'success')
      if (router.currentRoute.value === route) await router.push(`/docs/${group.id}`)
    } finally {
      convertingBooks.delete(book.id)
    }
  }, '转为分组失败')
}

export function moveDocTo(bookId: number, node: TreeNode) {
  return attempt(async () => {
    const target = await chooseDestination({ bookId, node })
    if (!target) return
    await store.moveDoc(node.id, bookId, { ...target, index: Number.MAX_SAFE_INTEGER })
    toast('已移动', 'success')
  }, '移动失败')
}

// runExport downloads the given nodes of a knowledge base, reporting progress in one toast.
export async function runExport(bookName: string, nodes: TreeNode[], zipName: string) {
  const progress = (message: string) => toast(message, 'loading', { key: 'export' })
  progress('正在准备导出…')
  try {
    const { exportNodes } = await import('./webExport')
    const r = await exportNodes(bookName, nodes, zipName, progress)
    const images = r.images ? `、${r.images} 个图片与附件` : ''
    const failed = r.failedImages ? `；${r.failedImages} 个图片或附件下载失败` : ''
    toast(`已导出 ${r.docs} 篇文档${images}${failed}`, r.failedImages ? 'error' : 'success', { key: 'export' })
  } catch (e) {
    toast(`导出失败：${errorMessage(e)}`, 'error', { key: 'export' })
  }
}

export function exportDoc(bookId: number, node: TreeNode) {
  const book = store.bookOf(bookId)
  return runExport(book?.name ?? '', [node], node.title)
}

export async function exportBook(book: Book) {
  try {
    const tree = await store.loadTree(book.id)
    if (!tree.length) {
      toast('这个知识库还没有文档', 'info')
      return
    }
    await runExport(book.name, tree, book.name)
  } catch (e) {
    toast(`导出失败：${errorMessage(e)}`, 'error')
  }
}

export function nodeMenu(bookId: number, node: TreeNode, options: { rename?: () => void; history?: boolean } = {}): MenuEntry[] {
  return [
    { label: '新建子文档', icon: FilePlus, run: () => newDoc(bookId, node.id) },
    { label: '从模板新建子文档', icon: PanelsTopLeft, run: () => newFromTemplate(bookId, node.id) },
    { label: '新建子分组', icon: FolderPlus, run: () => newGroup(bookId, node.id) },
    null,
    ...(node.kind === 'doc' ? [{ label: '编辑', icon: SquarePen, run: () => void router.push(`/docs/${node.id}/edit`) }] : []),
    { label: '重命名', icon: PencilLine, run: options.rename ?? (() => renameDoc(bookId, node)) },
    { label: '移动到…', icon: FolderInput, run: () => moveDocTo(bookId, node) },
    ...(node.kind === 'group' ? [{ label: '提取为知识库', icon: BookPlus, run: () => extractGroup(bookId, node) }] : []),
    ...(node.kind === 'doc' ? [{ label: '复制链接', icon: ClipboardCopy, run: () => copyDocLink(node.id) }] : []),
    ...(node.kind === 'doc' ? [{ label: '保存为文档模板', icon: PanelsTopLeft, run: () => saveDocTemplate(node.id) }] : []),
    ...(options.history && node.kind === 'doc' ? [{ label: '历史版本', icon: History, run: () => void router.push(`/docs/${node.id}/history`) }] : []),
    { label: '导出', icon: Download, description: node.children?.length ? '含子文档' : undefined, run: () => exportDoc(bookId, node) },
    null,
    ...(node.kind === 'group' ? [{ label: '解散分组', icon: FolderOutput, run: () => dissolveGroup(bookId, node) }] : []),
    { label: '删除', icon: Trash2, danger: true, run: () => deleteDoc(bookId, node) },
  ]
}

export function newBook(groupId = '') {
  return attempt(async () => {
    const route = router.currentRoute.value
    const group = store.state.bookGroups.groups.find((g) => g.id === groupId)
    const name = await prompt({ title: '新建知识库', label: group ? `创建到“${group.name}”` : undefined, placeholder: '知识库名称', confirmText: '新建' })
    if (!name) return
    const { book, refreshed } = await store.createBook(name, groupId)
    toast(`知识库已创建${refreshed ? '' : '，请刷新页面以更新列表'}`, 'success')
    if (route.path !== '/' && router.currentRoute.value === route) await router.push(`/books/${book.id}`)
  }, '新建知识库失败')
}

export function renameBook(book: Book) {
  return attempt(async () => {
    const name = await prompt({ title: '重命名知识库', value: book.name, confirmText: '保存' })
    if (name && name !== book.name) await store.updateBook(book.id, { name })
  }, '重命名失败')
}

export function editBookDescription(book: Book) {
  return attempt(async () => {
    const description = await prompt({ title: '知识库简介', value: book.description, placeholder: '一两句话介绍这个知识库', multiline: true, allowEmpty: true, confirmText: '保存' })
    if (description !== null && description !== book.description) await store.updateBook(book.id, { description })
  }, '保存简介失败')
}

export function deleteBook(book: Book) {
  return attempt(async () => {
    const ok = await confirm({ title: `删除知识库“${book.name}”？`, message: '知识库及其中的全部文档会移到回收站，可在回收站整体恢复。', confirmText: '移到回收站', danger: true })
    if (!ok) return
    await store.deleteBook(book.id)
    toast('已移到回收站', 'success')
    await router.replace('/')
  }, '删除失败')
}

export function copyBookLink(id: number) {
  return attempt(async () => {
    const ok = await copyText(new URL(`${base}books/${id}`, location.origin).href)
    toast(ok ? '链接已复制' : '复制失败，请手动复制地址栏中的链接', ok ? 'success' : 'error')
  }, '复制失败')
}

export function bookMenu(book: Book, options: { receive?: boolean; create?: boolean } = {}): MenuEntry[] {
  return [
    ...(options.create === false ? [] : [
      { label: '新建文档', icon: FilePlus, run: () => newDoc(book.id, null) },
      { label: '从模板新建', icon: PanelsTopLeft, run: () => newFromTemplate(book.id, null) },
      { label: '新建目录分组', icon: FolderPlus, run: () => newGroup(book.id, null) },
    ]),
    ...(options.receive ? [{ label: '从其他知识库移入', icon: FolderInput, run: () => { receiveDocsRequest.value = book } }] : []),
    { label: '转为分组…', icon: FolderOutput, run: () => bookToGroup(book) },
    null,
    { label: '重命名', icon: PencilLine, run: () => renameBook(book) },
    { label: '编辑简介', icon: SquarePen, run: () => editBookDescription(book) },
    { label: '移动到', icon: FolderInput, children: bookGroupChoices(book.id) },
    { label: '复制链接', icon: ClipboardCopy, run: () => copyBookLink(book.id) },
    { label: '导出知识库', icon: Download, run: () => exportBook(book) },
    null,
    { label: '删除知识库', icon: Trash2, danger: true, run: () => deleteBook(book) },
  ]
}

export function newBookGroup(bookId?: number) {
  return attempt(async () => {
    const name = await prompt({ title: '新建知识库分组', placeholder: '分组名称', confirmText: '新建' })
    if (!name) return
    if (name.trim() === '未分组') throw new Error('请使用其他名称，“未分组”用于尚未归类的知识库')
    if (store.state.bookGroups.groups.some((g) => g.name === name.trim())) throw new Error('已存在同名分组')
    const groups = store.state.bookGroups.groups.map((g) => ({ ...g, bookIds: g.bookIds.filter((id) => id !== bookId) }))
    await store.saveBookGroups([...groups, { id: crypto.randomUUID(), name: name.trim(), bookIds: bookId ? [bookId] : [] }])
  }, '新建分组失败')
}

export function moveBookGroup(bookId: number, groupId: string, target?: store.BookDropTarget) {
  return attempt(() => store.moveBookToGroup(bookId, groupId, target), '移动分组失败')
}

export function bookGroupChoices(bookId: number): MenuEntry[] {
  const current = store.state.bookGroups.groups.find((g) => g.bookIds.includes(bookId))?.id ?? ''
  return [
    ...store.bookSections.value.map((g) => ({ label: g.name, checked: current === g.id, run: () => current === g.id ? undefined : moveBookGroup(bookId, g.id) })),
    null,
    { label: '新建知识库分组', icon: FolderPlus, run: () => newBookGroup(bookId) },
  ]
}

export function bookGroupMenu(id: string): MenuEntry[] {
  const groups = store.state.bookGroups.groups
  const group = groups.find((g) => g.id === id)
  if (!group) return []
  const index = groups.indexOf(group)
  const reorder = (direction: number) => attempt(async () => {
    const next = [...store.state.bookGroups.groups]
    const from = next.findIndex((g) => g.id === id)
    if (from < 0 || from + direction < 0 || from + direction >= next.length) return
    next.splice(from, 1)
    next.splice(from + direction, 0, group)
    await store.saveBookGroups(next)
  }, '分组排序失败')
  return [
    { label: '新建知识库', icon: BookPlus, run: () => newBook(id) },
    null,
    { label: '重命名分组', icon: PencilLine, run: () => renameBookGroup(group) },
    { label: '上移分组', icon: ArrowUp, disabled: index === 0, run: () => reorder(-1) },
    { label: '下移分组', icon: ArrowDown, disabled: index === groups.length - 1, run: () => reorder(1) },
    null,
    { label: '删除分组', icon: Trash2, danger: true, run: () => attempt(async () => {
      if (!await confirm({ title: `删除分组“${group.name}”？`, message: '分组内的知识库会移至“未分组”，文档内容保留。', confirmText: '删除分组', danger: true })) return
      await store.saveBookGroups(store.state.bookGroups.groups.filter((g) => g.id !== id))
    }, '删除分组失败') },
  ]
}

function renameBookGroup(group: BookGroup) {
  return attempt(async () => {
    const name = await prompt({ title: '重命名分组', value: group.name, confirmText: '保存' })
    if (!name || name.trim() === group.name) return
    if (name.trim() === '未分组') throw new Error('请使用其他名称，“未分组”用于尚未归类的知识库')
    if (store.state.bookGroups.groups.some((g) => g.id !== group.id && g.name === name.trim())) throw new Error('已存在同名分组')
    await store.saveBookGroups(store.state.bookGroups.groups.map((g) => g.id === group.id ? { ...g, name: name.trim() } : g))
  }, '重命名分组失败')
}
