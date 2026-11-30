import { shallowRef } from 'vue'
import type { JSONContent } from '@tiptap/core'
import { api, type ImageSizes } from './api'
import { prompt } from '../ui/dialog'
import { toast } from '../ui/toast'

export interface TemplateWorkMonth {
  enabled: boolean
  titlePattern?: string
}

export interface TemplateEntry {
  id: string
  name: string
  kind: 'document' | 'snippet'
  revision: number
  updatedAt: string
  pinyin: string
  snippet: string
  workMonth?: TemplateWorkMonth
}

export interface ContentTemplate extends Omit<TemplateEntry, 'pinyin' | 'snippet'> {
  content: JSONContent
  html: string
  images: ImageSizes
  schemaVersion: number
  generatedTitle?: string
}

export const templateRequest = shallowRef<{ mode: 'create' | 'insert'; resolve: (value: ContentTemplate | null) => void } | null>(null)
export const saveTemplateRequest = shallowRef<{
  content: JSONContent
  defaultName: string
  suggestWorkMonth: boolean
  resolve: (saved: boolean) => void
} | null>(null)

export function chooseTemplate(mode: 'create' | 'insert'): Promise<ContentTemplate | null> {
  templateRequest.value?.resolve(null)
  return new Promise(resolve => { templateRequest.value = { mode, resolve } })
}

export function closeTemplates(value: ContentTemplate | null = null) {
  const request = templateRequest.value
  templateRequest.value = null
  request?.resolve(value)
}

export function closeSaveTemplate(saved = false) {
  const request = saveTemplateRequest.value
  saveTemplateRequest.value = null
  request?.resolve(saved)
}

function nodeText(node: JSONContent): string {
  if (typeof node.text === 'string') return node.text
  if (!Array.isArray(node.content)) return ''
  return node.content.map(nodeText).join('')
}

export function looksLikeWorkMonthDoc(content: JSONContent): boolean {
  const blocks = Array.isArray(content.content) ? content.content : []
  let hasCalendar = false
  let hasWeekHeading = false
  for (const block of blocks) {
    if (block.type === 'calendar') hasCalendar = true
    if (block.type === 'heading' && /^W\d+$/i.test(nodeText(block).trim())) hasWeekHeading = true
    if (hasCalendar && hasWeekHeading) return true
  }
  return false
}

export async function saveTemplate(content: JSONContent, kind: 'document' | 'snippet', defaultName = '') {
  if (kind === 'snippet') {
    const name = await prompt({ title: '保存为内容片段', placeholder: '起一个便于查找的名称', value: defaultName, confirmText: '保存' })
    if (!name) return
    await api('templates', { method: 'POST', json: { name, kind, content } })
    toast('内容片段已保存，可在 / 菜单中插入', 'success')
    return
  }
  saveTemplateRequest.value?.resolve(false)
  await new Promise<boolean>(resolve => {
    saveTemplateRequest.value = {
      content,
      defaultName,
      suggestWorkMonth: looksLikeWorkMonthDoc(content),
      resolve,
    }
  })
}
