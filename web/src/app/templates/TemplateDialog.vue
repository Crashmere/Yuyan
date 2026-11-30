<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { DialogContent, DialogOverlay, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'
import { CalendarDays, ChevronLeft, ChevronRight, Ellipsis, FileText, Layers, PencilLine, Trash2, X } from 'lucide-vue-next'
import { api, errorMessage } from '../../shared/api'
import { closeTemplates, templateRequest, type ContentTemplate, type TemplateEntry, type TemplateWorkMonth } from '../../shared/templates'
import { score, units } from '../../shared/searchMatch'
import { todayDate, workMonthBounds, workWeekCount, workWeekInfo } from '../../calendar/dates'
import { confirm, prompt } from '../../ui/dialog'
import { toast } from '../../ui/toast'
import ActionMenu from '../../ui/ActionMenu.vue'
import type { MenuEntry } from '../../ui/menu'
import { reserveImageSpace, stopLoading } from '../../shared/images'

function currentWorkMonth(): string {
  const info = workWeekInfo(todayDate())
  return `${String(info.year).padStart(4, '0')}-${String(info.month).padStart(2, '0')}`
}

function parseMonth(value: string): { year: number; month: number } {
  const match = /^(\d{4})-(\d{2})$/.exec(value)
  if (!match) {
    const info = workWeekInfo(todayDate())
    return { year: info.year, month: info.month }
  }
  return { year: Number(match[1]), month: Number(match[2]) }
}

function formatMonth(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

const request = templateRequest.value!
const entries = ref<TemplateEntry[]>([])
const query = ref('')
const kind = ref('all')
const failure = ref('')
const busy = ref(true)
const selected = ref<ContentTemplate | null>(null)
const selectedId = ref('')
const previewBusy = ref(false)
const previewError = ref('')
const preview = ref<HTMLElement | null>(null)

const thisWorkMonth = currentWorkMonth()
const selectedWorkMonth = ref(thisWorkMonth)
const customTitle = ref('')
const titleEdited = ref(false)

const filtered = computed(() => entries.value
  .map(item => ({ item, rank: query.value.trim() ? score(item.name, units(item.pinyin), query.value) : 1 }))
  .filter(({ item, rank }) => rank > 0 && (kind.value === 'all' || item.kind === kind.value))
  .sort((a, b) => b.rank - a.rank)
  .map(({ item }) => item))

const selectedEntry = computed(() => entries.value.find(item => item.id === selectedId.value) ?? null)
const selectedParts = computed(() => parseMonth(selectedWorkMonth.value))
const yearOptions = computed(() => {
  const baseYear = parseMonth(thisWorkMonth).year
  const years = new Set<number>([selectedParts.value.year])
  for (let y = baseYear - 3; y <= baseYear + 5; y++) {
    if (y >= 1000 && y <= 9999) years.add(y)
  }
  return [...years].sort((a, b) => a - b)
})
const workMonthSummary = computed(() => {
  const { year, month } = selectedParts.value
  const bounds = workMonthBounds(year, month)
  const weeks = workWeekCount(bounds.start, bounds.end)
  return `共 ${weeks} 周（${weeks * 5} 个工作日），${bounds.start} 至 ${bounds.end}`
})

async function load() {
  busy.value = true
  failure.value = ''
  try {
    entries.value = await api('templates')
  } catch (e) {
    failure.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}

onMounted(load)
let generation = 0
onBeforeUnmount(() => {
  generation++
  if (preview.value) stopLoading(preview.value)
})

async function select(item: TemplateEntry, resetTitle = true) {
  const token = ++generation
  if (preview.value) stopLoading(preview.value)
  selectedId.value = item.id
  if (resetTitle) {
    selected.value = null
    titleEdited.value = false
    customTitle.value = ''
  }
  previewBusy.value = true
  previewError.value = ''
  try {
    const queryMonth = item.workMonth?.enabled ? `?workMonth=${encodeURIComponent(selectedWorkMonth.value)}` : ''
    const value = await api<ContentTemplate>(`templates/${item.id}${queryMonth}`)
    if (token === generation) {
      selected.value = value
      if (item.workMonth?.enabled && (resetTitle || !titleEdited.value)) {
        customTitle.value = value.generatedTitle || value.name
      }
      await nextTick()
      if (token === generation && preview.value) reserveImageSpace(preview.value, value.images)
    }
  } catch (e) {
    if (token === generation) previewError.value = errorMessage(e)
  } finally {
    if (token === generation) previewBusy.value = false
  }
}

function setWorkMonth(next: string) {
  if (next === selectedWorkMonth.value) return
  selectedWorkMonth.value = next
  if (selectedEntry.value?.workMonth?.enabled) void select(selectedEntry.value, false)
}

function shiftWorkMonth(delta: number) {
  const { year, month } = selectedParts.value
  const total = year * 12 + (month - 1) + delta
  const nextYear = Math.min(9999, Math.max(1000, Math.floor(total / 12)))
  const nextMonth = ((total % 12) + 12) % 12 + 1
  setWorkMonth(formatMonth(nextYear, nextMonth))
}

function menu(item: TemplateEntry): MenuEntry[] {
  const items: MenuEntry[] = [
    {
      label: '重命名',
      icon: PencilLine,
      run: async () => {
        const name = await prompt({ title: '重命名模板或片段', value: item.name, confirmText: '保存' })
        if (!name || name === item.name) return
        await change(item, 'PATCH', { name })
      },
    },
  ]
  if (item.kind === 'document') {
    if (item.workMonth?.enabled) {
      items.push(
        {
          label: '修改工作月标题格式',
          icon: CalendarDays,
          run: async () => {
            const pattern = await prompt({
              title: '工作月文档标题格式',
              label: '支持 {YYYY}、{M}、{MM}',
              value: item.workMonth?.titlePattern || '{YYYY}年{M}月',
              placeholder: '{YYYY}年{M}月',
              confirmText: '保存',
            })
            if (!pattern) return
            await change(item, 'PATCH', { workMonth: { enabled: true, titlePattern: pattern } })
          },
        },
        {
          label: '取消工作月模板',
          icon: CalendarDays,
          run: async () => {
            await change(item, 'PATCH', { workMonth: { enabled: false } })
          },
        },
      )
    } else {
      items.push({
        label: '设为工作月模板',
        icon: CalendarDays,
        run: async () => {
          await change(item, 'PATCH', { workMonth: { enabled: true, titlePattern: '{YYYY}年{M}月' } })
        },
      })
    }
  }
  items.push({
    label: '删除',
    icon: Trash2,
    danger: true,
    run: async () => {
      if (await confirm({ title: `删除“${item.name}”？`, message: '已插入文档的内容会保留。', confirmText: '删除', danger: true })) {
        await change(item, 'DELETE')
      }
    },
  })
  return items
}

async function change(
  item: TemplateEntry,
  method: string,
  patch?: { name?: string; workMonth?: TemplateWorkMonth },
) {
  try {
    await api(`templates/${item.id}`, { method, json: { ...patch, baseRevision: item.revision } })
    const wasSelected = selectedId.value === item.id
    if (method === 'DELETE' && wasSelected) {
      generation++
      selected.value = null
      selectedId.value = ''
      previewBusy.value = false
    }
    await load()
    if (method !== 'DELETE' && wasSelected) {
      const updated = entries.value.find(entry => entry.id === item.id)
      if (updated) await select(updated, !updated.workMonth?.enabled)
    }
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), 'error')
    await load()
  }
}

function confirmSelected() {
  if (!selected.value || previewBusy.value) return
  if (request.mode === 'create' && selectedEntry.value?.workMonth?.enabled) {
    const title = customTitle.value.trim() || selected.value.generatedTitle || selected.value.name
    closeTemplates({ ...selected.value, generatedTitle: title })
    return
  }
  closeTemplates(selected.value)
}

function keydown(e: KeyboardEvent) {
  if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (e.target instanceof HTMLSelectElement) return
    e.preventDefault()
    const index = filtered.value.findIndex(item => item.id === selectedId.value)
    const count = filtered.value.length
    const at = index < 0 ? (e.key === 'ArrowDown' ? 0 : count - 1) : (index + (e.key === 'ArrowDown' ? 1 : count - 1)) % count
    const next = filtered.value[at]
    if (next) {
      void select(next)
      void nextTick(() => document.querySelector('.yy-template-row.active')?.scrollIntoView({ block: 'nearest' }))
    }
  } else if (e.key === 'Enter' && selected.value && !previewBusy.value && e.target instanceof HTMLInputElement) {
    e.preventDefault()
    confirmSelected()
  }
}
</script>

<template>
  <DialogRoot :open="true" @update:open="open => !open && closeTemplates()">
    <DialogPortal>
      <DialogOverlay class="yy-overlay" />
      <DialogContent class="yy-dialog yy-template-dialog" :aria-describedby="undefined" @keydown="keydown">
        <div class="yy-template-heading">
          <DialogTitle class="yy-dialog-title">{{ request.mode === 'create' ? '从模板新建' : '插入模板或片段' }}</DialogTitle>
          <button type="button" class="yy-icon-btn" aria-label="关闭" data-tip="关闭" @click="closeTemplates()"><X :size="18" /></button>
        </div>
        <input v-model="query" class="yy-input" aria-label="搜索模板或片段" placeholder="搜索名称、拼音或首字母" />
        <div class="yy-link-tabs">
          <button v-for="tab in [{ id: 'all', name: '全部' }, { id: 'document', name: '文档模板' }, { id: 'snippet', name: '内容片段' }]" :key="tab.id" type="button" :class="{ active: kind === tab.id }" @click="kind = tab.id">{{ tab.name }}</button>
        </div>
        <div class="yy-template-body">
          <div class="yy-template-list">
            <p v-if="busy || failure || !filtered.length" class="yy-picker-empty">{{ busy ? '正在加载…' : failure || (entries.length ? '没有匹配的内容' : '还没有模板或片段。在文档“更多操作”中保存模板，或选中内容后保存片段。') }}</p>
            <div v-for="item in filtered" :key="item.id" class="yy-template-row" :class="{ active: selectedId === item.id }">
              <button type="button" @click="select(item)">
                <component :is="item.workMonth?.enabled ? CalendarDays : item.kind === 'document' ? FileText : Layers" :size="17" />
                <span>
                  <span class="yy-template-name-line">
                    <strong>{{ item.name }}</strong>
                    <em v-if="item.workMonth?.enabled" class="yy-template-badge">工作月</em>
                  </span>
                  <small>{{ item.snippet || (item.workMonth?.enabled ? '按工作月生成' : item.kind === 'document' ? '文档模板' : '内容片段') }}</small>
                </span>
              </button>
              <ActionMenu :items="menu(item)" content-class="yy-template-menu">
                <button type="button" class="yy-icon-btn" aria-label="管理模板" data-tip="管理模板"><Ellipsis :size="16" /></button>
              </ActionMenu>
            </div>
          </div>
          <div ref="preview" class="yy-template-preview">
            <div v-if="selectedEntry?.workMonth?.enabled" class="yy-template-workmonth">
              <div class="yy-template-workmonth-row">
                <span class="yy-template-workmonth-label">目标工作月</span>
                <div class="yy-template-workmonth-controls">
                  <button type="button" class="yy-icon-btn" aria-label="上一工作月" data-tip="上一工作月" @click="shiftWorkMonth(-1)"><ChevronLeft :size="15" /></button>
                  <select
                    class="yy-template-month-select"
                    aria-label="年份"
                    :value="selectedParts.year"
                    @change="e => setWorkMonth(formatMonth(Number((e.target as HTMLSelectElement).value), selectedParts.month))"
                  >
                    <option v-for="y in yearOptions" :key="y" :value="y">{{ y }}年</option>
                  </select>
                  <select
                    class="yy-template-month-select"
                    aria-label="月份"
                    :value="selectedParts.month"
                    @change="e => setWorkMonth(formatMonth(selectedParts.year, Number((e.target as HTMLSelectElement).value)))"
                  >
                    <option v-for="m in 12" :key="m" :value="m">{{ m }}月</option>
                  </select>
                  <button type="button" class="yy-icon-btn" aria-label="下一工作月" data-tip="下一工作月" @click="shiftWorkMonth(1)"><ChevronRight :size="15" /></button>
                  <button type="button" class="yy-btn small" :disabled="selectedWorkMonth === thisWorkMonth" @click="setWorkMonth(thisWorkMonth)">本工作月</button>
                </div>
              </div>
              <p class="yy-template-workmonth-summary">{{ workMonthSummary }}</p>
              <div v-if="request.mode === 'create'" class="yy-template-workmonth-title">
                <label for="yy-template-doc-title">文档标题</label>
                <input
                  id="yy-template-doc-title"
                  v-model="customTitle"
                  class="yy-input"
                  placeholder="输入文档标题"
                  @input="titleEdited = true"
                />
              </div>
            </div>
            <p v-if="!selected" class="yy-picker-empty">{{ previewBusy ? '正在加载预览…' : previewError || '选择一项查看内容' }}</p>
            <template v-else>
              <h3>{{ request.mode === 'create' && selectedEntry?.workMonth?.enabled ? (customTitle.trim() || selected.generatedTitle || selected.name) : selected.name }}</h3>
              <div class="yy-content" @click.prevent v-html="selected.html"></div>
            </template>
          </div>
        </div>
        <div class="yy-dialog-actions">
          <button type="button" class="yy-btn" @click="closeTemplates()">取消</button>
          <button type="button" class="yy-btn primary" :disabled="!selected || previewBusy" @click="confirmSelected">{{ request.mode === 'create' ? '新建文档' : '插入内容' }}</button>
        </div>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
