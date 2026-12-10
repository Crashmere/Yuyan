<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom'
import {
  CalendarDays, Check, ChevronLeft, ChevronRight, ChevronDown,
  Plus, Save, Trash2, X, Maximize2, Minimize2, Copy, ClipboardPaste, ListFilter, Search, ZoomIn, ZoomOut,
} from 'lucide-vue-next'
import { errorMessage } from '../shared/api'
import { confirm, prompt } from '../ui/dialog'
import { copyText } from '../shared/clipboard'
import { decodeCalendar, encodeCalendar } from './transfer'
import IconButton from '../ui/IconButton.vue'
import DateRangeField from './DateRangeField.vue'
import { animateCalendar } from './motion'
import { toast } from '../ui/toast'
import { searchTerms } from '../shared/searchMatch'
import {
  addDays, addUnits, adjustPeriod, assignPeriodLanes, axisLength, canonicalRange, computeInitialViewport, dateAtPosition, dayPosition, matchWorkMonthRange, minPeriodWidth,
  parseCalendarDate, periodDays, periodDaysLabel, periodDurationLabel, periodGeometry, periodRangeLabel, periodSpan, todayDate, unitBounds, windowCells,
  workMonthRange, workWeekInfo, type DateRangeMode,
} from './dates'
import type { CalendarData, CalendarDisplayRange, CalendarEntry, CalendarPrecision } from '../schema/calendar'
import { calendarCellWidths } from '../schema/calendar'

const props = defineProps<{ model: CalendarData; readonly?: boolean; selected?: boolean }>()
const emit = defineEmits<{ change: [value: CalendarData]; undo: [redo: boolean] }>()
const root = ref<HTMLElement | null>(null)
const widthFrame = ref<HTMLElement | null>(null)
const savedWidth = ref(props.model.width ?? null)
const liveWidth = ref<number | null>(null)
const availableWidth = ref(0)
const frameOffset = ref(0)
const panelStyle = computed(() => {
  if (expanded.value) return undefined
  const width = Math.min(availableWidth.value, liveWidth.value ?? savedWidth.value ?? availableWidth.value)
  return { width: width ? `${width}px` : '100%', marginLeft: `${frameOffset.value + (availableWidth.value - width) / 2}px` }
})
const inspector = ref<HTMLElement | null>(null)
const expanded = ref(false)
const collapsed = ref(!!props.model.collapsed)
const workdaysOnly = ref(!!props.model.workdaysOnly)
const workWeeks = ref(!!props.model.workWeeks)
const displayRange = ref<CalendarDisplayRange | null>(props.model.displayRange ? { ...props.model.displayRange } : null)
const timelineRange = computed(() => props.readonly ? displayRange.value : null)
const rangeInspector = ref<HTMLElement | null>(null)
const rangeButton = ref<HTMLButtonElement | null>(null)
const rangeSide = ref('bottom')
const rangePosition = ref({ left: '0px', top: '0px', visibility: 'hidden' as 'hidden' | 'visible', '--range-join-left': '0px', '--range-join-width': '0px', '--range-corner-radius': '12px' })
const rangeDraft = ref<(CalendarDisplayRange & { precision: DateRangeMode }) | null>(null)
const rangeBaseline = ref('')
const displayRangeError = ref('')
const rangeDirty = computed(() => !!rangeDraft.value && JSON.stringify(rangeDraft.value) !== rangeBaseline.value)
watch([rangeInspector, rangeButton, expanded], ([panel, button], _, onCleanup) => {
  if (!panel || !button) return
  let active = true, presented = false
  rangePosition.value.visibility = 'hidden'
  const stop = autoUpdate(button, panel, async () => {
    const { x, y, placement } = await computePosition(button, panel, {
      strategy: 'fixed', placement: 'bottom-end', middleware: [offset(-1), flip(), shift({ padding: 8 }), size({ padding: 8, apply({ availableHeight, elements }) {
        elements.floating.style.setProperty('--range-max-height', `${Math.max(0, availableHeight)}px`)
      } })],
    })
    if (!active) return
    const anchor = button.getBoundingClientRect()
    rangeSide.value = placement.startsWith('top') ? 'top' : 'bottom'
    rangePosition.value = { left: `${x}px`, top: `${y}px`, visibility: 'visible', '--range-join-left': `${anchor.left - x + 1}px`, '--range-join-width': `${anchor.width - 2}px`, '--range-corner-radius': Math.abs(anchor.right - x - panel.offsetWidth) < 2 ? '0px' : '12px' }
    if (!presented) {
      presented = true
      await nextTick()
      if (active) animateCalendar(panel, [{ opacity: 0, scale: '1 .97' }, { opacity: 1, scale: '1' }], 140)
    }
  })
  onCleanup(() => { active = false; stop() })
})
const titleInput = ref<HTMLInputElement | null>(null)
let collapsedAnchor = props.model.center || todayDate()
async function toggleCollapsed() {
  if (dragging.value) return
  if (!collapsed.value) collapsedAnchor = viewportDate()
  collapsed.value = !collapsed.value
  publish()
  if (!collapsed.value) {
    if (initialPositionPending) await initializeTimeline()
    else await centerTimeline(collapsedAnchor)
  }
}
let relocating = false
async function toggleExpanded(event?: MouseEvent) {
  const anchor = viewportDate()
  collapsed.value = false
  relocating = true
  const focused = event?.currentTarget as HTMLElement | undefined
    ?? (root.value?.contains(document.activeElement) ? document.activeElement as HTMLElement : root.value)
  expanded.value = !expanded.value
  await nextTick()
  // Let the new container finish layout before restoring its horizontal position.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  if (disposed) return
  if (initialPositionPending) await initializeTimeline()
  else await centerTimeline(anchor)
  animateCalendar(root.value, [{ opacity: .55 }, { opacity: 1 }])
  relocating = false
  // Teleport moves the focused control out of its parent; restore focus after the move.
  if (!disposed) focused?.focus({ preventScroll: true })
}
const calendarTitle = ref(props.model.title)
function calendarData(): CalendarData {
  return { version: 1, title: calendarTitle.value, grain: grain.value, center: center.value, collapsed: collapsed.value, workdaysOnly: workdaysOnly.value, workWeeks: workWeeks.value, cellWidth: savedCellWidth.value, width: savedWidth.value, displayRange: displayRange.value ? { ...displayRange.value } : null,
    periods: periods.value.map(period => ({ ...period })) }
}
function publish() {
  if (props.readonly) return
  emit('change', calendarData())
}
function renameCalendar() {
  calendarTitle.value = [...calendarTitle.value.trim()].slice(0, 120).join('') || '日历'
  if (calendarTitle.value !== props.model.title) publish()
}
function toggleWorkdaysOnly() {
  if (props.readonly || dragging.value) return
  const anchor = viewportDate()
  workdaysOnly.value = !workdaysOnly.value
  publish()
  void centerTimeline(anchor).then(() => animateCalendar(timelineScroll.value, [{ opacity: .55 }, { opacity: 1 }], 180))
}
function toggleWorkWeeks() {
  if (props.readonly || dragging.value) return
  const anchor = viewportDate()
  workWeeks.value = !workWeeks.value
  publish()
  void centerTimeline(anchor).then(() => animateCalendar(timelineScroll.value, [{ opacity: .55 }, { opacity: 1 }], 180))
}
async function editDisplayRange() {
  if (props.readonly || dragging.value || !await flush()) return
  draft.value = null
  if (displayRange.value) {
    const { startDate, endDate } = displayRange.value
    let precision: DateRangeMode = 'day'
    if (matchWorkMonthRange(startDate, endDate)) precision = 'workMonth'
    else {
      const month = canonicalRange(startDate, endDate, 'month')
      const year = canonicalRange(startDate, endDate, 'year')
      if (month.startDate === startDate && month.endDate === endDate) precision = 'month'
      else if (year.startDate === startDate && year.endDate === endDate) precision = 'year'
    }
    rangeDraft.value = { startDate, endDate, precision }
  } else {
    const anchor = viewportWidth.value ? viewportDate() : (center.value || today.value)
    if (workWeeks.value) {
      const info = workWeekInfo(anchor)
      const month = `${String(info.year).padStart(4, '0')}-${String(info.month).padStart(2, '0')}-01`
      rangeDraft.value = { ...workMonthRange(month, month), precision: 'workMonth' }
    } else {
      const range = viewportWidth.value ? canonicalRange(visibleStart.value, visibleEnd.value, grain.value) : canonicalRange(anchor, anchor, grain.value)
      rangeDraft.value = { ...range, precision: grain.value }
    }
  }
  rangeBaseline.value = JSON.stringify(rangeDraft.value)
  displayRangeError.value = ''
  await nextTick()
  rangeInspector.value?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
}
function closeDisplayRange() {
  rangeDraft.value = null
  displayRangeError.value = ''
  root.value?.querySelector<HTMLButtonElement>('.yy-calendar-range-toggle')?.focus({ preventScroll: true })
}
function applyDisplayRange(unlimited = false): boolean {
  if (props.readonly || (!unlimited && (!rangeDraft.value || displayRangeError.value))) {
    if (displayRangeError.value) toast(displayRangeError.value, 'error')
    return false
  }
  displayRange.value = unlimited ? null : { startDate: rangeDraft.value!.startDate, endDate: rangeDraft.value!.endDate }
  publish()
  closeDisplayRange()
  return true
}
function dayCountLabel(period: Pick<CalendarEntry, 'startDate' | 'endDate'>) {
  return periodDaysLabel(period, workdaysOnly.value)
}
function durationLabel(period: Pick<CalendarEntry, 'startDate' | 'endDate' | 'precision'>) {
  return periodDurationLabel(period, workdaysOnly.value)
}
const transferring = ref(false)
let disposed = false
async function copyCalendar() {
  if (transferring.value) return
  transferring.value = true
  try {
    const data = calendarData()
    if (draftDirty.value && draft.value && !props.readonly) {
      if (rangeError.value) { await flush(); return }
      const value = draft.value
      const period = { ...draftPayload(value), title: value.title.trim(), note: value.note.trim(), id: value.id ?? Math.max(0, ...data.periods.map(p => p.id)) + 1 }
      const index = data.periods.findIndex(p => p.id === period.id)
      if (index < 0) data.periods.push(period)
      else data.periods[index] = period
    }
    const text = encodeCalendar(data)
    const copied = await copyText(text)
    if (disposed) return
    if (copied) toast('日历已复制，可在另一个日历中导入', 'success')
    else await prompt({ title: '未能自动复制，请手动复制以下内容', value: text, multiline: true, confirmText: '完成' })
  } catch (error) { if (!disposed) toast(errorMessage(error), 'error') }
  finally { transferring.value = false }
}
async function importCalendar() {
  if (transferring.value || props.readonly) return
  transferring.value = true
  let text = '', reason = ''
  try {
    // Read during the click gesture, before opening any lazy dialog or awaiting a save.
    try { text = await navigator.clipboard.readText() }
    catch { reason = '浏览器未能读取剪贴板，请在下方粘贴日历字符串' }
    while (!disposed) {
      if (reason) {
        const value = await prompt({ title: '导入日历', label: reason, value: text, placeholder: '粘贴 YYCAL1: 开头的完整字符串', multiline: true, confirmText: '导入' })
        if (value === null || disposed) return
        text = value
      }
      let data: CalendarData
      try { data = decodeCalendar(text) }
      catch (error) { reason = errorMessage(error); continue }
      // Preserve a valid pending edit as the state restored by document undo.
      if (!await flush() || disposed) return
      calendarTitle.value = data.title
      grain.value = data.grain
      savedCellWidth.value = data.cellWidth ?? null
      savedWidth.value = data.width ?? null
      zoomWidth.value = savedCellWidth.value ?? calendarCellWidths[data.grain].default
      center.value = data.center
      collapsed.value = !!data.collapsed
      workdaysOnly.value = !!data.workdaysOnly
      workWeeks.value = !!data.workWeeks
      displayRange.value = data.displayRange ? { ...data.displayRange } : null
      periods.value = data.periods.map(p => ({ ...p }))
      draft.value = null
      emit('change', data)
      await initializeTimeline()
      if (!disposed) toast(`已导入 ${data.periods.length} 个事件，可撤销恢复原日历`, 'success')
      return
    }
  } finally { transferring.value = false }
}
function syncModel() {
  const width = props.model.cellWidth ?? null
  const displayChanged = grain.value !== props.model.grain || savedCellWidth.value !== width
  calendarTitle.value = props.model.title
  grain.value = props.model.grain
  savedCellWidth.value = width
  savedWidth.value = props.model.width ?? null
  if (displayChanged) zoomWidth.value = width ?? calendarCellWidths[grain.value].default
  center.value = props.model.center
  collapsed.value = !!props.model.collapsed
  workdaysOnly.value = !!props.model.workdaysOnly
  workWeeks.value = !!props.model.workWeeks
  displayRange.value = props.model.displayRange ? { ...props.model.displayRange } : null
  periods.value = props.model.periods.map(p => ({ ...p }))
}
watch(() => props.model, () => {
  const previous = JSON.stringify(periods.value)
  const previousRange = JSON.stringify(displayRange.value)
  const grainChanged = grain.value !== props.model.grain
  const dayLayoutChanged = workdaysOnly.value !== !!props.model.workdaysOnly || workWeeks.value !== !!props.model.workWeeks
  const anchor = grainChanged || dayLayoutChanged ? viewportDate() : null
  syncModel()
  // Undo or external document updates replace the event draft as well.
  if (previous !== JSON.stringify(props.model.periods)) draft.value = null
  if (previousRange !== JSON.stringify(displayRange.value)) {
    rangeDraft.value = null
    displayRangeError.value = ''
    if (props.readonly) void initializeTimeline()
  } else if (grainChanged || (dayLayoutChanged && grain.value === 'day')) {
    void centerTimeline(anchor!)
  }
})

const grains: { value: CalendarPrecision; label: string }[] = [
  { value: 'year', label: '年' },
  { value: 'month', label: '月' },
  { value: 'day', label: '日' },
]
const colors = [
  { value: 'emerald', label: '松石绿' },
  { value: 'blue', label: '湖蓝' },
  { value: 'violet', label: '鸢尾紫' },
  { value: 'amber', label: '琥珀' },
  { value: 'rose', label: '蔷薇' },
  { value: 'cyan', label: '青色' },
  { value: 'slate', label: '岩灰' },
  { value: 'lime', label: '青柠' },
]

const grain = ref<CalendarPrecision>(props.model.grain)
const center = ref(props.model.center)
const axisCenter = ref(props.model.center || todayDate())
const periods = ref<CalendarEntry[]>(props.model.periods.map(p => ({ ...p })))
const timelineScroll = ref<HTMLElement | null>(null)
const timeline = ref<HTMLElement | null>(null)
const scrollLeft = ref(0)
const viewportWidth = ref(0)
const axisWidth = ref(0)
const showList = ref(false)
const listQuery = ref('')
const showValidation = ref(false)
const dateInputError = ref('')
// Recomputed when the local day rolls over so status labels never go stale.
const today = ref(todayDate())
const dragging = ref(false)
// Cell the pointer is resting over empty timeline space, hinting that a click there creates.
const hoverCell = ref<number | null>(null)
// True on wide screens, where the editor docks beside the timeline instead of covering it.
const wideViewport = ref(false)
const gestureLanes = ref<ReturnType<typeof assignPeriodLanes> | null>(null)

interface Draft extends Omit<CalendarEntry, 'id'> {
  id: number | null
}
const draft = ref<Draft | null>(null)
const draftBaseline = ref('')

// Editing saves the default width; reading may zoom locally without rewriting it.
const savedCellWidth = ref(props.model.cellWidth ?? null)
const zoomWidth = ref(savedCellWidth.value ?? calendarCellWidths[grain.value].default)
const unitWidth = computed(() => zoomWidth.value)
const canZoomOut = computed(() => zoomWidth.value > calendarCellWidths[grain.value].min + .5)
const canZoomIn = computed(() => zoomWidth.value < calendarCellWidths[grain.value].max - .5)
const axisStart = computed(() => unitBounds(timelineRange.value?.startDate ?? '1000-01-01', grain.value).start)
const axisEnd = computed(() => unitBounds(timelineRange.value?.endDate ?? '9999-12-31', grain.value).end)
const cells = computed(() => windowCells(axisCenter.value, grain.value, 192, timelineRange.value, workdaysOnly.value, workWeeks.value))
const axisUnits = computed(() => axisLength(cells.value))
const cellWidth = computed(() => axisWidth.value / axisUnits.value || unitWidth.value)
const rulerCells = computed(() => {
  const result: typeof cells.value = []
  for (const cell of cells.value) {
    const previous = result.at(-1)
    if (workdaysOnly.value && cell.weekend && previous?.weekend) {
      previous.end = cell.end
      previous.weight += cell.weight
      previous.current ||= cell.current
      previous.boundary ||= cell.boundary
    } else result.push({ ...cell })
  }
  return result
})
const axisColumns = computed(() => rulerCells.value.map(cell => `${cell.weight}fr`).join(' '))
interface WeekSpan {
  key: string
  monday: string
  centerDate: string
  year: number
  month: number
  week: number
  weight: number
  weekend: boolean
  current: boolean
  monthStart: boolean
  rangeLabel: string
}
const showWorkWeeks = computed(() => workWeeks.value && grain.value === 'day')
const headerHeight = computed(() => showWorkWeeks.value ? 82 : 58)
const weekSpans = computed<WeekSpan[]>(() => {
  if (!showWorkWeeks.value) return []
  const spans: WeekSpan[] = []
  for (const cell of rulerCells.value) {
    const info = workWeekInfo(cell.start)
    const key = cell.weekend ? `w:${info.monday}` : `d:${info.monday}`
    const previous = spans.at(-1)
    if (previous && previous.key === key) {
      previous.weight += cell.weight
      previous.current ||= cell.current
    } else {
      const mon = parseCalendarDate(info.monday)
      const fri = parseCalendarDate(info.friday)
      spans.push({
        key,
        monday: info.monday,
        centerDate: info.wednesday,
        year: info.year,
        month: info.month,
        week: info.week,
        weight: cell.weight,
        weekend: cell.weekend,
        current: cell.current,
        monthStart: !cell.weekend && info.week === 1,
        rangeLabel: `${mon.getUTCMonth() + 1}/${mon.getUTCDate()}–${fri.getUTCMonth() + 1}/${fri.getUTCDate()}`,
      })
    }
  }
  return spans
})
const weekColumns = computed(() => weekSpans.value.map(span => `${span.weight}fr`).join(' '))
const visibleStart = computed(() => dateAtPosition(scrollLeft.value / cellWidth.value, cells.value))
const visibleEnd = computed(() => dateAtPosition((scrollLeft.value + viewportWidth.value - 1) / cellWidth.value, cells.value))
const windowLabel = computed(() => periodRangeLabel({ startDate: visibleStart.value, endDate: visibleEnd.value, precision: grain.value }))
const timelineMinWidth = computed(() => axisUnits.value * unitWidth.value)
const todayGeometry = computed(() => periodGeometry({ startDate: today.value, endDate: today.value }, cells.value))
const listPeriods = computed(() => {
  const terms = searchTerms(listQuery.value)
  // The list stays stable while editing; only saved events appear, never the live draft preview.
  return [...periods.value].filter(p => terms.every(term => `${p.title}\n${p.note}\n${p.startDate}\n${p.endDate}\n${periodRangeLabel(p)}`.toLocaleLowerCase().includes(term)))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.id - b.id)
})
function periodStatus(period: Pick<CalendarEntry, 'startDate' | 'endDate'>) {
  return period.startDate > today.value ? '未开始' : period.endDate < today.value ? '已结束' : '进行中'
}
const currentCount = computed(() => periods.value.filter(p => p.startDate <= today.value && p.endDate >= today.value).length)
// Nearest event fully outside the current viewport, used by the edge jump arrows.
const nearestBefore = computed(() => {
  let best: CalendarEntry | null = null
  for (const period of periods.value) if (period.endDate >= axisStart.value && period.endDate < visibleStart.value && (!best || period.endDate > best.endDate)) best = period
  return best
})
const nearestAfter = computed(() => {
  let best: CalendarEntry | null = null
  for (const period of periods.value) if (period.startDate <= axisEnd.value && period.startDate > visibleEnd.value && (!best || period.startDate < best.startDate)) best = period
  return best
})

function draftAsPeriod(): CalendarEntry | null {
  if (!draft.value) return null
  return {
    ...draft.value,
    id: draft.value.id ?? -1,
  }
}

const renderedPeriods = computed(() => {
  // Editing never writes the document until applied, but the open draft previews live on the
  // timeline so a side-docked panel or keyboard nudge shows the bar move as the dates change.
  const preview = draft.value ? draftAsPeriod() : null
  if (!preview) return periods.value
  if (preview.id === -1) return [...periods.value, preview]
  return periods.value.map((period) => period.id === preview.id ? preview : period)
})
// A title that does not fit inside its bar is drawn just after the bar, as in a Gantt chart. Lane
// packing reserves that label room in the current grain so it never runs under the next bar.
const labelFamily = ref('sans-serif')
const titleFont = '650 12px', durationFont = '10px', outsideTitleMax = 240
let measureContext: CanvasRenderingContext2D | null | undefined
const textWidths = new Map<string, number>()
function textWidth(text: string, font: string) {
  const key = `${font} ${labelFamily.value}\n${text}`
  let width = textWidths.get(key)
  if (width == null) {
    measureContext ??= document.createElement('canvas').getContext('2d')
    if (measureContext) measureContext.font = `${font} ${labelFamily.value}`
    // Two spare pixels absorb tabular digits and rounding differences from CSS layout.
    width = Math.ceil(measureContext ? measureContext.measureText(text).width : [...text].length * 12) + 2
    textWidths.set(key, width)
  }
  return width
}
const savedTitles = computed(() => new Map(periods.value.map(period => [period.id, period.title])))
function measurePeriodLabel(period: CalendarEntry, unit: number, minimum: number) {
  const span = periodSpan(period, grain.value, workdaysOnly.value)
  const bar = Math.max(minimum, (span.end - span.start) * unit)
  // Borders (4 px), horizontal padding (24 px), and a 2 px spare leave this much room
  // for text inside the bar; keep in step with .yy-calendar-period-text's max-width.
  const inner = bar - 30
  const duration = textWidth(durationLabel(period), durationFont)
  // Stay inside whenever the bar shows at least as much of the title as a capped outside label.
  const fits = (width: number) => inner >= Math.min(width, outsideTitleMax)
  const title = textWidth(period.title || '未命名事件', titleFont)
  // Reserve room by the saved title so typing in the editor never reshuffles lanes.
  const packed = textWidth(savedTitles.value.get(period.id) || '未命名事件', titleFont)
  return {
    outside: !fits(title),
    duration: !fits(title) || inner >= title + 8 + duration,
    start: span.start,
    barEnd: span.end,
    end: span.start + (fits(packed) ? bar : bar + 8 + Math.min(packed, outsideTitleMax) + 8 + duration + 12) / unit,
  }
}
const periodLabels = computed(() => {
  const unit = cellWidth.value
  const minimum = Math.max(9, minPeriodWidth / 100 * timelineMinWidth.value)
  const labels = new Map<number, { outside: boolean; duration: boolean; start: number; end: number }>()
  for (const period of renderedPeriods.value) {
    const measured = measurePeriodLabel(period, unit, minimum)
    labels.set(period.id, { outside: measured.outside, duration: measured.duration, start: measured.start, end: measured.end })
  }
  return labels
})
function packLanes() {
  return assignPeriodLanes(renderedPeriods.value, period => periodLabels.value.get(period.id)!)
}
const laneLayout = computed(() => gestureLanes.value ?? packLanes())
const visiblePeriods = computed(() => renderedPeriods.value.flatMap((period) => {
  const geometry = periodGeometry(period, cells.value)
  return geometry ? [{ period, geometry, lane: laneLayout.value.lanes.get(period.id) ?? 0, label: periodLabels.value.get(period.id)! }] : []
}))
const laneCount = computed(() => Math.max(0, ...visiblePeriods.value.map(p => p.lane + 1)))
// Cap height so a crowded calendar scrolls vertically instead of pushing the page down.
const maxLanes = computed(() => expanded.value ? 24 : 7)
const timelineHeight = computed(() => Math.max(164, headerHeight.value + Math.min(laneCount.value, maxLanes.value) * 48 + 14))
const timelineInnerHeight = computed(() => Math.max(164, headerHeight.value + laneCount.value * 48 + 14))
const scrollsVertically = computed(() => timelineInnerHeight.value > timelineHeight.value)
// Highlight the open draft's bar whether it is being dragged or edited in the side panel.
const selectedID = computed(() => draft.value?.id ?? null)
const inspectorOpen = computed(() => !!draft.value && !dragging.value)
watch(inspectorOpen, async (open) => {
  await nextTick()
  if (disposed) return
  if (open) focusInspector()
  else if (!dragging.value) root.value?.focus({ preventScroll: true })
})
function focusInspector() {
  const first = inspector.value?.querySelector<HTMLInputElement>('[name="calendar-title"]') ?? inspector.value
  first?.focus({ preventScroll: true })
}
function containInspectorScroll(event: WheelEvent | TouchEvent) {
  if (!(event.target as Element).closest('.yy-calendar-inspector-body')) event.preventDefault()
}
const draftDirty = computed(() => !!draft.value && JSON.stringify(draftPayload(draft.value)) !== draftBaseline.value)
const rangeError = computed(() => {
  const value = draft.value
  if (!value) return ''
  if (dateInputError.value) return dateInputError.value
  if (value.id == null && periods.value.length >= 2000) return '单个日历最多保存 2,000 个事件'
  if (!value.title.trim()) return '请填写事件名称'
  if ([...value.title.trim()].length > 120) return '事件名称不能超过 120 个字符'
  if ([...value.note].length > 2000) return '标注不能超过 2,000 个字符'
  try {
    parseCalendarDate(value.startDate)
    parseCalendarDate(value.endDate)
  } catch {
    return '请选择有效的起始和结束时间'
  }
  if (value.startDate > value.endDate) return '结束时间不能早于起始时间'
  return ''
})

function draftPayload(value: Draft): Omit<CalendarEntry, 'id'> {
  return {
    title: value.title,
    note: value.note,
    startDate: value.startDate,
    endDate: value.endDate,
    precision: value.precision,
    color: value.color,
  }
}

function openPeriod(period: CalendarEntry) {
  showValidation.value = false
  const value: Draft = {
    id: period.id,
    title: period.title,
    note: period.note,
    startDate: period.startDate,
    endDate: period.endDate,
    precision: period.precision,
    color: period.color,
  }
  draft.value = value
  draftBaseline.value = JSON.stringify(draftPayload(value))
}

function openNew(start: string, end: string, precision = grain.value) {
  showValidation.value = false
  const range = canonicalRange(start, end, precision)
  const value: Draft = {
    id: null,
    title: '',
    note: '',
    ...range,
    precision,
    color: 'emerald',
  }
  draft.value = value
  draftBaseline.value = JSON.stringify(draftPayload(value))
  void nextTick(focusInspector)
}

async function newAtCenter() {
  if (props.readonly) return
  if (periods.value.length >= 2000) { toast('单个日历最多保存 2,000 个事件', 'info'); return }
  if (!await flush() || disposed) return
  const anchor = collapsed.value ? collapsedAnchor : viewportDate()
  const range = unitBounds(anchor, grain.value)
  openNew(range.start, range.end)
}

async function closeDraft(force = false) {
  if (!draft.value) return
  if (!force && (draftDirty.value || dateInputError.value)) {
    const ok = await confirm({ title: '放弃未保存的修改？', message: '时间、名称或标注的修改还没有保存。', confirmText: '放弃修改', danger: true })
    if (!ok) { focusInspector(); return }
  }
  draft.value = null
}

function saveDraft(notify = true) {
  const value = draft.value
  if (!value || props.readonly) return
  if (rangeError.value) {
    showValidation.value = true
    toast(rangeError.value, 'error')
    return
  }
  if (value.id != null && !draftDirty.value) { draft.value = null; return }
  const saved: CalendarEntry = {
    ...draftPayload(value), title: value.title.trim(), note: value.note.trim(),
    id: value.id ?? Math.max(0, ...periods.value.map(p => p.id)) + 1,
  }
  const index = periods.value.findIndex(period => period.id === saved.id)
  if (index >= 0) periods.value.splice(index, 1, saved)
  else periods.value.push(saved)
  periods.value.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.id - b.id)
  draft.value = null
  publish()
  void nextTick(() => {
    const bar = root.value?.querySelector<HTMLElement>(`[data-period-id="${saved.id}"]`)
    animateCalendar(bar, [{ opacity: .4, filter: 'brightness(1.12)' }, { opacity: 1, filter: 'brightness(1)' }], 180)
  })
  if (notify) toast('事件已应用到文档', 'success', { key: 'calendar-applied' })
}

async function selectPeriod(period: CalendarEntry) {
  if (draft.value?.id !== period.id && !await flush()) return
  if (disposed) return
  if (draft.value?.id !== period.id) openPeriod(period)
}

// Locating an event only moves the viewport; it must not rewrite the configured grain.
async function locateEvent(period: CalendarEntry) {
  const days = periodDays(period)
  const target = addDays(period.startDate, Math.floor((days - 1) / 2))
  await centerTimeline(target)
}

// Jump the viewport to an off-screen event without changing grain or writing the document.
async function jumpToEvent(period: CalendarEntry | null) {
  if (!period) return
  const target = addDays(period.startDate, Math.floor((periodDays(period) - 1) / 2))
  axisCenter.value = viewportDate()
  await centerTimeline(target)
  animateCalendar(timelineScroll.value, [{ opacity: .62 }, { opacity: 1 }], 140)
}

function duplicateDraft() {
  if (!draft.value) return
  if (periods.value.length >= 2000) { toast('单个日历最多保存 2,000 个事件', 'info'); return }
  if (rangeError.value) { showValidation.value = true; toast(rangeError.value, 'error'); return }
  const value = { ...draft.value }
  openNew(value.startDate, value.endDate, value.precision)
  Object.assign(draft.value!, { title: `${[...value.title].slice(0, 116).join('')}（副本）`, note: value.note, color: value.color })
}

function setDuration(amount: number) {
  if (!draft.value) return
  const last = addUnits(draft.value.startDate, draft.value.precision, amount - 1)
  if (last.length === 10 && last <= '9999-12-31') draft.value.endDate = unitBounds(last, draft.value.precision).end
}

async function removeDraft() {
  const value = draft.value
  if (!value || value.id == null || props.readonly) return
  const ok = await confirm({ title: `删除“${value.title}”？`, message: '这个时间段和标注会从文档日历移除，可以通过文档撤销恢复。', confirmText: '删除', danger: true })
  if (!ok || disposed) return
  periods.value = periods.value.filter(period => period.id !== value.id)
  await closeDraft(true)
  publish()
  toast('事件已删除', 'success')
}

function changeDraftDates(value: { startDate: string; endDate: string; precision: DateRangeMode }) {
  if (draft.value && value.precision !== 'workMonth') Object.assign(draft.value, value)
}

function syncViewport() {
  const element = timelineScroll.value
  if (!element) return
  scrollLeft.value = element.scrollLeft
  viewportWidth.value = element.clientWidth
  axisWidth.value = timeline.value?.offsetWidth ?? 0
}

let rebasing = false
async function scrollTimeline() {
  syncViewport()
  const element = timelineScroll.value
  if (!element || rebasing || relocating) return
  if (barGesture?.moved) updateBar(edgeX)
  if (createGesture) updateCreate(edgeX)
  const buffer = Math.max(viewportWidth.value * 2, unitWidth.value * 48)
  const left = element.scrollLeft < buffer && cells.value[0].start > axisStart.value
  const right = element.scrollWidth - element.clientWidth - element.scrollLeft < buffer && cells.value.at(-1)!.end < axisEnd.value
  if (!left && !right) return
  rebasing = true
  selectionMotionPaused.value = true
  const oldScroll = element.scrollLeft
  const oldCells = cells.value
  const oldStart = oldCells[0].start
  axisCenter.value = viewportDate()
  const newStart = cells.value[0].start
  const units = newStart >= oldStart ? dayPosition(newStart, oldCells) : -dayPosition(oldStart, cells.value)
  const offset = units * unitWidth.value
  await nextTick()
  if (disposed) return
  // Recycle offscreen cells while keeping every visible date at the same pixel.
  element.scrollLeft = oldScroll - offset
  if (barGesture) barGesture.startScroll -= offset
  syncViewport()
  // Recycled axis coordinates must snap before restoring range interpolation.
  creatingSelection.value?.getBoundingClientRect()
  selectionMotionPaused.value = false
  rebasing = false
}

function wheelTimeline(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    if (event.ctrlKey || event.metaKey) zoomTimeline(event)
    return
  }
  const element = timelineScroll.value
  if (!element) return
  const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? element.clientWidth : 1
  if (!event.shiftKey) {
    // An ordinary wheel never pans the timeline sideways. When lanes overflow it
    // scrolls them vertically; otherwise the page scrolls as usual.
    if (scrollsVertically.value && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
      const max = element.scrollHeight - element.clientHeight
      const next = Math.max(0, Math.min(max, element.scrollTop + event.deltaY * unit))
      if (next !== element.scrollTop) { event.preventDefault(); element.scrollTop = next; syncViewport() }
      return
    }
    // Native horizontal scrolling (horizontal wheel / trackpad) is retained:
    // do not intercept it; the browser scrolls the container and @scroll recycles.
    return
  }
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (!delta) return
  event.preventDefault()
  element.scrollLeft += delta * unit
  void scrollTimeline()
}

// Zooming scales the width of each cell in the current grain (equivalently, how many
// cells fit in the viewport). The anchor date keeps its place under the pointer for a
// wheel zoom and at the centre for the toolbar buttons.
async function zoomTo(width: number, anchor: string, fraction = .5) {
  const limits = calendarCellWidths[grain.value]
  const next = Math.min(limits.max, Math.max(limits.min, width))
  if (Math.abs(next - zoomWidth.value) < .01) return
  zoomWidth.value = next
  if (!props.readonly) {
    savedCellWidth.value = next
    publish()
  }
  await nextTick()
  const element = timelineScroll.value
  if (disposed || !element) return
  syncViewport()
  element.scrollLeft = Math.max(0, dateOffset(anchor) - fraction * element.clientWidth)
  syncViewport()
}

function zoomBy(factor: number) {
  void zoomTo(zoomWidth.value * factor, viewportDate())
}

function zoomTimeline(event: WheelEvent) {
  if (dragging.value || !timeline.value || !timelineScroll.value) return
  const delta = event.deltaY || event.deltaX
  if (!delta) return
  event.preventDefault()
  // Pinch-zoom arrives as ctrl/meta plus small wheel deltas; scale continuously by the
  // amount reported, clamped per event so one mouse-wheel notch stays a modest step.
  const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? timelineScroll.value.clientWidth : 1
  const factor = Math.min(1.3, Math.max(.77, Math.exp(-delta * unit * .0016)))
  const timelineRect = timeline.value.getBoundingClientRect()
  const position = Math.max(0, Math.min(axisUnits.value - .001, (event.clientX - timelineRect.left) / timelineRect.width * axisUnits.value))
  const scrollRect = timelineScroll.value.getBoundingClientRect()
  const fraction = Math.min(1, Math.max(0, (event.clientX - scrollRect.left) / scrollRect.width))
  void zoomTo(zoomWidth.value * factor, dateAtPosition(position, cells.value), fraction)
}

function viewportDate(sync = true) {
  if (sync) syncViewport()
  return axisWidth.value && viewportWidth.value ? dateAtPosition((scrollLeft.value + viewportWidth.value / 2) / cellWidth.value, cells.value) : (center.value || today.value)
}

function dateOffset(date: string) {
  const bounds = unitBounds(date, grain.value)
  const weight = cells.value.find(cell => cell.start <= date && cell.end >= date)?.weight ?? 1
  return (dayPosition(date, cells.value) + weight * .5 / periodDays({ startDate: bounds.start, endDate: bounds.end })) * cellWidth.value
}

// The grain is a saved setting of the calendar block, configurable only while editing;
// reading always opens at the saved grain and browsing never rewrites it.
function setGrain(value: CalendarPrecision, date = viewportDate()) {
  if (dragging.value || props.readonly || value === grain.value) return
  grain.value = value
  savedCellWidth.value = null
  zoomWidth.value = calendarCellWidths[value].default
  publish()
  void centerTimeline(date).then(() => animateCalendar(timelineScroll.value, [{ opacity: .55 }, { opacity: 1 }], 140))
}

function cellTip(cell: (typeof cells.value)[number]): string {
  if (grain.value === 'year') return `定位到 ${cell.primary}年`
  if (grain.value === 'month') return `定位到 ${cell.secondary}年${cell.primary}`
  return workdaysOnly.value && cell.weekend ? `周末已折叠 · ${cell.start}${cell.end !== cell.start ? ` 至 ${cell.end}` : ''}` : `定位到 ${cell.start}`
}

async function centerTimeline(date = center.value || today.value) {
  initialPositionPending = false
  axisCenter.value = date
  await nextTick()
  const element = timelineScroll.value
  if (element) {
    syncViewport()
    const offset = dateOffset(date)
    element.scrollLeft = Math.max(0, offset - element.clientWidth / 2)
    syncViewport()
  }
}

let initialPositionPending = true
let initToken = 0
async function initializeTimeline() {
  initialPositionPending = true
  const token = ++initToken
  await nextTick()
  if (disposed || token !== initToken) return
  const element = timelineScroll.value
  if (!element?.clientWidth) return
  syncViewport()
  const unit = unitWidth.value
  const minimum = Math.max(9, minPeriodWidth / 100 * timelineMinWidth.value)
  const items = periods.value.map(period => {
    const measured = measurePeriodLabel(period, unit, minimum)
    return { barStart: measured.start, barEnd: measured.barEnd, visualEnd: measured.end }
  })
  const result = computeInitialViewport({
    items,
    today: today.value,
    fallbackCenter: center.value,
    grain: grain.value,
    workdaysOnly: workdaysOnly.value,
    displayRange: displayRange.value,
    viewportWidth: element.clientWidth,
    unitWidth: unit,
    readonly: !!props.readonly,
  })
  axisCenter.value = result.axisCenter
  await nextTick()
  if (disposed || token !== initToken || !timelineScroll.value?.clientWidth) return
  syncViewport()
  if (result.winStart == null || !cells.value.length) {
    timelineScroll.value.scrollLeft = 0
  } else {
    const cellsStart = periodSpan({ startDate: cells.value[0].start, endDate: cells.value[0].start }, grain.value, workdaysOnly.value).start
    const maxScroll = Math.max(0, timelineScroll.value.scrollWidth - timelineScroll.value.clientWidth)
    timelineScroll.value.scrollLeft = Math.min(maxScroll, Math.max(0, (result.winStart - cellsStart) * cellWidth.value))
  }
  syncViewport()
  initialPositionPending = false
}

interface CreateGesture {
  pointerId: number
  startDate: string
}
let createGesture: CreateGesture | null = null
const creatingRange = ref<{ start: string; end: string } | null>(null)
const creatingSelection = ref<HTMLElement | null>(null)
const selectionMotionPaused = ref(false)
const creatingGeometry = computed(() => creatingRange.value ? periodGeometry({ startDate: creatingRange.value.start, endDate: creatingRange.value.end }, cells.value) : null)

function cellIndex(clientX: number): number {
  const element = timeline.value
  if (!element) return 0
  const rect = element.getBoundingClientRect()
  const date = dateAtPosition((clientX - rect.left) / cellWidth.value, cells.value)
  return cells.value.findIndex(cell => cell.start <= date && cell.end >= date)
}
function pointerUnit(clientX: number): number {
  const cell = cells.value[cellIndex(clientX)]
  return periodSpan({ startDate: cell.start, endDate: cell.end }, grain.value).start
}

function beginCreate(event: PointerEvent) {
  if (props.readonly || event.button !== 0 || event.pointerType === 'touch' || !timeline.value) return
  if ((event.target as HTMLElement).closest('button, .yy-calendar-header')) return
  if (draftDirty.value) {
    toast('请先保存或取消当前修改', 'info')
    return
  }
  const index = cellIndex(event.clientX)
  createGesture = { pointerId: event.pointerId, startDate: cells.value[index].start }
  dragging.value = true
  creatingRange.value = { start: cells.value[index].start, end: cells.value[index].end }
  root.value?.focus({ preventScroll: true })
  timeline.value.setPointerCapture(event.pointerId)
  event.preventDefault()
}

function moveCreate(event: PointerEvent) {
  if (!createGesture) {
    // No drag in progress: hint that empty space is clickable by ghosting the hovered cell.
    hoverCell.value = props.readonly || draft.value || event.pointerType === 'touch'
      || (event.target as HTMLElement).closest('.yy-calendar-period, .yy-calendar-header') ? null : cellIndex(event.clientX)
    return
  }
  if (event.pointerId !== createGesture.pointerId) return
  edgeScroll(event.clientX)
  updateCreate(event.clientX)
}
function leaveCreate() { hoverCell.value = null }

const hoverGeometry = computed(() => {
  if (hoverCell.value == null || dragging.value || !cells.value[hoverCell.value]) return null
  const cell = cells.value[hoverCell.value]
  return periodGeometry({ startDate: cell.start, endDate: cell.end }, cells.value)
})

function endCreate(event: PointerEvent) {
  if (!createGesture || event.pointerId !== createGesture.pointerId) return
  const range = creatingRange.value
  createGesture = null
  creatingRange.value = null
  stopEdgeScroll()
  dragging.value = false
  if (range && event.type === 'pointerup') openNew(range.start, range.end)
}

type BarMode = 'move' | 'start' | 'end'
interface BarGesture {
  pointerId: number
  startX: number
  period: CalendarEntry
  mode: BarMode
  moved: boolean
  target: HTMLElement
  draftBefore: Draft | null
  baselineBefore: string
  startScroll: number
  startUnit: number
}
let barGesture: BarGesture | null = null
let edgeFrame = 0
let edgeX = 0
function stopEdgeScroll() {
  cancelAnimationFrame(edgeFrame)
  edgeFrame = 0
}
function edgeScroll(clientX: number) {
  edgeX = clientX
  if (edgeFrame) return
  const step = () => {
    edgeFrame = 0
    const element = timelineScroll.value
    if (!element || (!barGesture && !createGesture)) return
    if (rebasing) { edgeFrame = requestAnimationFrame(step); return }
    const rect = element.getBoundingClientRect()
    const speed = edgeX < rect.left + 40 ? -Math.min(14, (rect.left + 40 - edgeX) / 3)
      : edgeX > rect.right - 40 ? Math.min(14, (edgeX - rect.right + 40) / 3) : 0
    if (!speed) return
    const before = element.scrollLeft
    element.scrollLeft += speed
    if (element.scrollLeft === before) return
    syncViewport()
    if (barGesture) updateBar(edgeX)
    else if (createGesture) updateCreate(edgeX)
    void scrollTimeline()
    edgeFrame = requestAnimationFrame(step)
  }
  edgeFrame = requestAnimationFrame(step)
}

function updateCreate(clientX: number) {
  if (!createGesture) return
  const cell = cells.value[cellIndex(clientX)]
  const range = canonicalRange(createGesture.startDate, cell.start, grain.value)
  creatingRange.value = { start: range.startDate, end: range.endDate }
}

function beginBar(event: PointerEvent, period: CalendarEntry, mode: BarMode) {
  event.stopPropagation()
  if (period.id === -1) return
  if (props.readonly) { void selectPeriod(period); return }
  if ((draftDirty.value || dateInputError.value) && rangeError.value) { void flush(); return }
  if (draftDirty.value && draft.value?.id !== period.id) {
    saveDraft(false)
  }
  if (event.pointerType === 'touch' || event.button !== 0) {
    if (event.pointerType === 'touch' && mode === 'move') void selectPeriod(period)
    return
  }
  const target = event.currentTarget as HTMLElement
  root.value?.focus({ preventScroll: true })
  target.setPointerCapture(event.pointerId)
  barGesture = { pointerId: event.pointerId, startX: event.clientX, period: { ...period }, mode, moved: false, target,
    draftBefore: draft.value ? { ...draft.value } : null, baselineBefore: draftBaseline.value, startScroll: timelineScroll.value?.scrollLeft ?? 0,
    startUnit: pointerUnit(event.clientX) }
  gestureLanes.value = packLanes()
  target.addEventListener('pointermove', moveBar)
  target.addEventListener('pointerup', endBar)
  target.addEventListener('pointercancel', endBar)
  event.preventDefault()
}

function moveBar(event: PointerEvent) {
  const gesture = barGesture
  if (!gesture || gesture.pointerId !== event.pointerId || !timeline.value) return
  edgeScroll(event.clientX)
  updateBar(event.clientX)
}

function updateBar(clientX: number) {
  const gesture = barGesture
  if (!gesture) return
  const distance = clientX - gesture.startX + (timelineScroll.value?.scrollLeft ?? 0) - gesture.startScroll
  if (!gesture.moved && Math.abs(distance) < 5) return
  gesture.moved = true
  dragging.value = true
  const delta = workdaysOnly.value && grain.value === 'day'
    ? Math.round(pointerUnit(clientX) - gesture.startUnit)
    : Math.round(distance / cellWidth.value)
  const adjusted = adjustPeriod(gesture.period, grain.value, delta, gesture.mode)
  if (draft.value?.id !== gesture.period.id) openPeriod(gesture.period)
  if (draft.value) Object.assign(draft.value, { startDate: adjusted.startDate, endDate: adjusted.endDate })
}

function endBar(event: PointerEvent) {
  const gesture = barGesture
  if (!gesture || gesture.pointerId !== event.pointerId) return
  gesture.target.removeEventListener('pointermove', moveBar)
  gesture.target.removeEventListener('pointerup', endBar)
  gesture.target.removeEventListener('pointercancel', endBar)
  stopEdgeScroll()
  barGesture = null
  gestureLanes.value = null
  dragging.value = false
  if (event.type === 'pointercancel') {
    draft.value = gesture.draftBefore
    draftBaseline.value = gesture.baselineBefore
    return
  }
  if (!gesture.moved) {
    if (draft.value?.id !== gesture.period.id) openPeriod(gesture.period)
    return
  }
  saveDraft()
}

function onKey(event: KeyboardEvent) {
  event.stopPropagation()
  if (rangeDraft.value && !event.defaultPrevented && !event.isComposing) {
    if (event.key === 'Escape') { event.preventDefault(); closeDisplayRange() }
    else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); applyDisplayRange() }
    return
  }
  if (event.key === 'Escape' && widthGesture.value) { event.preventDefault(); widthGesture.value.cancel(); return }
  if (event.key === 'Escape' && (barGesture || createGesture)) {
    event.preventDefault()
    if (barGesture) endBar(new PointerEvent('pointercancel', { pointerId: barGesture.pointerId }))
    if (createGesture) endCreate(new PointerEvent('pointercancel', { pointerId: createGesture.pointerId }))
    return
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.isComposing && event.key.toLowerCase() === 'z' && !(event.target as HTMLElement).closest('input, textarea')) {
    event.preventDefault()
    emit('undo', event.shiftKey)
    return
  }
  if (event.key === 'Escape' && !draft.value && expanded.value) { void toggleExpanded(); event.preventDefault(); return }
  if (!draft.value || event.defaultPrevented || event.isComposing) return
  if (!props.readonly && !(event.target as HTMLElement).closest('input, textarea') && nudgeDraft(event)) return
  if (event.key === 'Escape' && props.readonly) {
    event.preventDefault()
    void closeDraft()
  } else if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
    event.preventDefault()
    void saveDraft()
  }
}

// Arrow keys shift the open draft by one of its own units; Shift+arrow stretches the end only.
function nudgeDraft(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false
  const value = draft.value
  if (!value || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return false
  event.preventDefault()
  const amount = event.key === 'ArrowRight' ? 1 : -1
  const base: CalendarEntry = { ...draftPayload(value), id: value.id ?? -1 }
  const next = adjustPeriod(base, value.precision, amount, event.shiftKey ? 'end' : 'move')
  if (next.startDate === value.startDate && next.endDate === value.endDate) return true
  Object.assign(value, { startDate: next.startDate, endDate: next.endDate })
  // Keep the moving bar in view without recentering the whole axis.
  void nextTick(() => {
    const bar = timeline.value?.querySelector<HTMLElement>(`[data-period-id="${value.id ?? -1}"]`)
    bar?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  return true
}

let resizeObserver: ResizeObserver | undefined
let frameObserver: ResizeObserver | undefined
let layoutObserver: MutationObserver | undefined
function measureWidth() {
  const frame = widthFrame.value
  if (!frame) return
  const box = frame.getBoundingClientRect()
  const host = frame.parentElement?.closest('.yy-calendar-node, [data-calendar]')
  const top = host?.parentElement?.matches('.yy-content, .ProseMirror')
  const page = frame.closest<HTMLElement>('main')
  if (!top || !page) { availableWidth.value = box.width; frameOffset.value = 0; return }
  const area = frame.closest<HTMLElement>('.yy-editor-body') ?? page
  frameObserver?.observe(area)
  const app = frame.closest('.yy-app')
  if (app) layoutObserver?.observe(app, { attributes: true, attributeFilter: ['class', 'style'] })
  const edge = area.getBoundingClientRect()
  const padding = getComputedStyle(area)
  const sidebar = document.querySelector<HTMLElement>('.yy-sidebar')
  const sidebarRight = sidebar?.getClientRects().length && matchMedia('(min-width: 1701px)').matches && !app?.matches('.sidebar-collapsed, .focus-mode') ? sidebar.offsetWidth : 0
  const aside = page.querySelector<HTMLElement>('.yy-doc-aside')
  if (aside) { frameObserver?.observe(aside); layoutObserver?.observe(aside, { attributes: true, attributeFilter: ['class'] }) }
  const right = aside?.getClientRects().length && !aside.classList.contains('is-peek') && !aside.classList.contains('outline-open')
    ? aside.getBoundingClientRect().left - 24 : edge.right - parseFloat(padding.paddingRight)
  const left = Math.max(edge.left + parseFloat(padding.paddingLeft), sidebarRight ? sidebarRight + 24 : 0)
  availableWidth.value = Math.max(0, right - left)
  frameOffset.value = left - box.left
}
const widthGesture = ref<{ cancel(): void } | null>(null)
function startWidthResize(event: PointerEvent, direction: -1 | 1) {
  if (event.button !== 0 || props.readonly || expanded.value || dragging.value || !root.value) return
  event.preventDefault()
  event.stopPropagation()
  root.value.focus({ preventScroll: true })
  const target = event.currentTarget as HTMLElement
  const start = root.value.getBoundingClientRect().width
  const startX = event.clientX
  try { target.setPointerCapture(event.pointerId) } catch { /* Synthetic pointer checks have no capture. */ }
  const move = (next: PointerEvent) => {
    const min = Math.min(280, availableWidth.value)
    liveWidth.value = Math.round(Math.min(availableWidth.value, Math.max(min, start + direction * (next.clientX - startX) * 2)))
  }
  const finish = (next?: PointerEvent) => {
    target.removeEventListener('pointermove', move)
    target.removeEventListener('pointerup', finish)
    target.removeEventListener('pointercancel', cancel)
    target.removeEventListener('lostpointercapture', cancel)
    widthGesture.value = null
    const value = liveWidth.value
    liveWidth.value = null
    if (next?.type === 'pointerup' && value !== null && value !== Math.round(start)) {
      savedWidth.value = value >= availableWidth.value - 1 ? null : value
      publish()
    }
  }
  const cancel = () => finish()
  widthGesture.value = { cancel }
  target.addEventListener('pointermove', move)
  target.addEventListener('pointerup', finish)
  target.addEventListener('pointercancel', cancel)
  target.addEventListener('lostpointercapture', cancel)
}
function resetWidth() { savedWidth.value = null; publish() }
let dayTimer: ReturnType<typeof setTimeout> | undefined
function refreshToday() {
  const now = todayDate()
  if (now !== today.value) today.value = now
  clearTimeout(dayTimer)
  // Wake just after the next local midnight; a wrong clock or sleep is caught on visibility.
  const next = new Date()
  next.setHours(24, 0, 2, 0)
  dayTimer = setTimeout(refreshToday, Math.min(next.getTime() - Date.now(), 2_147_483_647))
}
function onVisible() { if (document.visibilityState === 'visible') refreshToday() }
// A right-docked editor only fits when the viewport is wide; narrower falls back to the modal.
const wideQuery = matchMedia('(min-width: 900px)')
function syncWide() { wideViewport.value = wideQuery.matches }
onMounted(() => {
  frameObserver = new ResizeObserver(measureWidth)
  layoutObserver = new MutationObserver(measureWidth)
  if (widthFrame.value) frameObserver.observe(widthFrame.value)
  measureWidth()
  if (root.value) labelFamily.value = getComputedStyle(root.value).fontFamily || 'sans-serif'
  refreshToday()
  syncWide()
  wideQuery.addEventListener('change', syncWide)
  document.addEventListener('visibilitychange', onVisible)
  resizeObserver = new ResizeObserver(() => {
    if (relocating || rebasing || collapsed.value) return
    if (initialPositionPending) { void initializeTimeline(); return }
    if (dragging.value) { syncViewport(); return }
    const previousWidth = viewportWidth.value
    const anchor = viewportDate(false)
    syncViewport()
    if (viewportWidth.value === previousWidth) return
    const element = timelineScroll.value
    if (element) element.scrollLeft = dateOffset(anchor) - viewportWidth.value / 2
    syncViewport()
  })
  // Wait for measureWidth()'s panelStyle update to flush before locking initial viewport position.
  void nextTick(() => {
    if (!disposed && timelineScroll.value) resizeObserver?.observe(timelineScroll.value)
  })
})
onBeforeUnmount(() => {
  disposed = true
  resizeObserver?.disconnect()
  frameObserver?.disconnect()
  layoutObserver?.disconnect()
  widthGesture.value?.cancel()
  clearTimeout(dayTimer)
  wideQuery.removeEventListener('change', syncWide)
  document.removeEventListener('visibilitychange', onVisible)
  stopEdgeScroll()
  if (barGesture) {
    barGesture.target.removeEventListener('pointermove', moveBar)
    barGesture.target.removeEventListener('pointerup', endBar)
    barGesture.target.removeEventListener('pointercancel', endBar)
  }
})
function locate(value: string) {
  try { parseCalendarDate(value) } catch { return }
  if (value < '1000-01-01' || value > '9999-12-31') return
  void centerTimeline(value).then(() => animateCalendar(timelineScroll.value, [{ opacity: .55 }, { opacity: 1 }], 140))
}
async function flush(): Promise<boolean> {
  renameCalendar()
  if (!props.readonly && rangeDraft.value) {
    if (displayRangeError.value) {
      toast(`日历显示范围未完成：${displayRangeError.value}`, 'error')
      rangeInspector.value?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
      return false
    }
    if (rangeDirty.value) applyDisplayRange()
    else closeDisplayRange()
  }
  if ((!draftDirty.value && !dateInputError.value) || props.readonly) return true
  if (rangeError.value) {
    showValidation.value = true
    await nextTick()
    toast(`日历还有未完成的事件：${rangeError.value}`, 'error')
    focusInspector()
    return false
  }
  saveDraft(false)
  return !draftDirty.value
}
async function revealMatch(query: string): Promise<HTMLElement | null> {
  collapsed.value = false
  showList.value = true
  listQuery.value = query
  await nextTick()
  const period = listPeriods.value[0]
  if (period) await locateEvent(period)
  return root.value?.querySelector<HTMLElement>('.yy-calendar-list-text') ?? root.value
}
defineExpose({ flush, isDirty: () => draftDirty.value || !!dateInputError.value || rangeDirty.value || !!displayRangeError.value || calendarTitle.value !== props.model.title, revealMatch })
</script>

<template>
  <div ref="widthFrame" class="yy-calendar-width-frame">
  <Teleport to="body" :disabled="!expanded">
  <section ref="root" class="yy-calendar-panel" :class="{ expanded, readonly, dragging, collapsed, 'is-selected': selected, resizing: liveWidth !== null }" :style="panelStyle" :data-mode-shortcut="!readonly && !dragging && !widthGesture ? 'Escape' : null" tabindex="-1" @keydown="onKey">
    <div class="yy-calendar-block-head">
      <div class="yy-calendar-heading">
      <button type="button" class="yy-calendar-toggle" :aria-label="collapsed ? '展开日历内容' : '收起日历内容'" :data-tip="collapsed ? '展开日历内容' : '收起日历内容'" :aria-expanded="!collapsed" @click="toggleCollapsed"><ChevronDown :size="15" /></button>
      <CalendarDays :size="18" />
      <button v-if="readonly" type="button" class="yy-calendar-title yy-calendar-title-button" @click="toggleCollapsed">{{ calendarTitle || '日历' }}</button>
      <input v-else ref="titleInput" v-model="calendarTitle" class="yy-calendar-title" maxlength="120" aria-label="日历名称" placeholder="日历" @change="renameCalendar" @keydown.enter.prevent="!$event.isComposing && (renameCalendar(), titleInput?.blur())" />
      <span class="yy-calendar-block-count">{{ periods.length }} 个事件</span>
      <span v-if="currentCount" class="yy-calendar-current-count">{{ currentCount }} 个进行中</span>
      </div>
      <span v-if="!collapsed" class="yy-calendar-window">{{ windowLabel }}</span>
      <div class="yy-calendar-block-actions">
        <div v-if="!readonly" class="yy-calendar-grain-setting">
          <span aria-hidden="true">展示维度</span>
          <div class="yy-calendar-segments" aria-label="展示维度" :style="{ '--segment-index': grains.findIndex(item => item.value === grain) }">
            <button v-for="item in grains" :key="item.value" type="button" :aria-pressed="grain === item.value" :class="{ active: grain === item.value }" @click="setGrain(item.value)">{{ item.label }}</button>
          </div>
        </div>
        <button v-if="!readonly" ref="rangeButton" type="button" class="yy-btn small yy-calendar-range-toggle" :class="{ active: displayRange, open: rangeDraft }" :data-side="rangeSide" :aria-expanded="!!rangeDraft" aria-label="设置日历显示范围" @click="editDisplayRange">显示范围</button>
        <button v-if="!readonly" type="button" class="yy-btn small yy-calendar-workdays" :class="{ active: workdaysOnly }" :aria-pressed="workdaysOnly" data-tip="天数仅统计周一至周五，日视图折叠周末" @click="toggleWorkdaysOnly"><Check v-if="workdaysOnly" :size="14" />仅统计工作日</button>
        <button v-if="!readonly" type="button" class="yy-btn small yy-calendar-workweeks" :class="{ active: workWeeks }" :aria-pressed="workWeeks" data-tip="日视图按周一至周五划分工作周（按周三归属月份）" @click="toggleWorkWeeks"><Check v-if="workWeeks" :size="14" />按工作周</button>
        <template v-if="!collapsed">
          <div class="yy-calendar-zoom" aria-label="格宽缩放">
            <IconButton label="缩小格宽" :disabled="!canZoomOut" @click="zoomBy(1 / 1.25)"><ZoomOut :size="16" /></IconButton>
            <IconButton label="扩大格宽" :disabled="!canZoomIn" @click="zoomBy(1.25)"><ZoomIn :size="16" /></IconButton>
          </div>
          <button type="button" class="yy-btn small" :disabled="today < axisStart || today > axisEnd" @click="locate(todayDate())">今天</button>
          <IconButton label="事件列表" class="yy-calendar-list-toggle" :class="{ active: showList }" :aria-expanded="showList" @click="showList = !showList"><ListFilter :size="16" /></IconButton>
        </template>
        <IconButton label="复制日历" :disabled="transferring" @click="copyCalendar"><Copy :size="16" /></IconButton>
        <IconButton v-if="!readonly" label="从剪贴板导入（替换当前日历，可撤销）" :disabled="transferring" @click="importCalendar"><ClipboardPaste :size="16" /></IconButton>
        <IconButton v-if="!readonly" label="新建事件" class="yy-calendar-new" @click="newAtCenter"><Plus :size="17" /></IconButton>
        <IconButton :label="expanded ? '收起日历' : '展开日历'" @click="toggleExpanded"><Minimize2 v-if="expanded" :size="17" /><Maximize2 v-else :size="17" /></IconButton>
      </div>
    </div>
    <template v-if="!readonly && !expanded">
      <div class="yy-calendar-width-handle left" role="separator" aria-label="调整日历左侧宽度" aria-orientation="vertical" tabindex="-1" data-tip="拖动调整宽度，双击恢复全宽" @pointerdown="startWidthResize($event, -1)" @dblclick="resetWidth"></div>
      <div class="yy-calendar-width-handle right" role="separator" aria-label="调整日历右侧宽度" aria-orientation="vertical" tabindex="-1" data-tip="拖动调整宽度，双击恢复全宽" @pointerdown="startWidthResize($event, 1)" @dblclick="resetWidth"></div>
    </template>
    <Transition name="yy-calendar-reveal">
    <div v-show="!collapsed" class="yy-calendar-reveal" :inert="collapsed">
    <section class="yy-calendar-workspace">
      <div class="yy-calendar-main">
        <div class="yy-calendar-frame">
          <Transition name="yy-calendar-edge">
          <button v-if="nearestBefore" type="button" class="yy-calendar-edge start" :data-tip="`跳到更早的事件 · ${nearestBefore.title || '未命名事件'}`" aria-label="跳到更早的事件" @click="jumpToEvent(nearestBefore)"><ChevronLeft :size="18" /></button>
          </Transition>
          <Transition name="yy-calendar-edge">
          <button v-if="nearestAfter" type="button" class="yy-calendar-edge end" :data-tip="`跳到更晚的事件 · ${nearestAfter.title || '未命名事件'}`" aria-label="跳到更晚的事件" @click="jumpToEvent(nearestAfter)"><ChevronRight :size="18" /></button>
          </Transition>
          <div ref="timelineScroll" class="yy-calendar-scroll" :class="{ 'scrolls-y': scrollsVertically }" :style="{ maxHeight: `${timelineHeight}px` }" @scroll="scrollTimeline" @wheel="wheelTimeline">
            <div
              ref="timeline"
              class="yy-calendar-timeline"
              :class="{ compact: unitWidth < 40 }"
              :style="{ minWidth: `${timelineMinWidth}px`, height: `${timelineInnerHeight}px`, '--calendar-columns': axisColumns, '--calendar-week-columns': weekColumns, '--calendar-header-height': `${headerHeight}px` }"
              @pointerdown="beginCreate"
              @pointermove="moveCreate"
              @pointerup="endCreate"
              @pointercancel="endCreate"
              @pointerleave="leaveCreate"
            >
              <div class="yy-calendar-header">
                <div v-if="showWorkWeeks" class="yy-calendar-weeks">
                  <template v-for="span in weekSpans" :key="span.key">
                    <span v-if="span.weekend" class="yy-calendar-week-gap" :class="{ folded: workdaysOnly }" aria-hidden="true">{{ workdaysOnly ? '' : '周末' }}</span>
                    <button v-else type="button" class="yy-calendar-week" :class="{ current: span.current, 'month-start': span.monthStart, narrow: span.weight < 2.5 }" :data-tip="`${span.year}年${span.month}月 第${span.week}周（${span.rangeLabel}）· 点击定位到本周`" @click="locate(span.centerDate)">
                      <span class="yy-calendar-week-badge">{{ span.month === 1 && span.week === 1 ? `${span.year}年1月` : `${span.month}月` }} W{{ span.week }}</span>
                      <small>{{ span.rangeLabel }}</small>
                    </button>
                  </template>
                </div>
                <div class="yy-calendar-ruler">
                  <button v-for="cell in rulerCells" :key="cell.start" type="button" class="yy-calendar-cell" :class="{ current: cell.current, weekend: cell.weekend, boundary: cell.boundary, folded: workdaysOnly && cell.weekend }" :data-date="cell.start" :data-end="cell.end" :data-tip="cellTip(cell)" :aria-label="cellTip(cell)" @click="locate(cell.start)">
                    <span v-if="workdaysOnly && cell.weekend" class="yy-calendar-weekend-mark" aria-hidden="true"></span>
                    <template v-else><strong>{{ cell.primary }}</strong><span>{{ cell.secondary }}</span></template>
                  </button>
                </div>
              </div>
              <div class="yy-calendar-grid" aria-hidden="true">
                <span v-for="cell in rulerCells" :key="cell.start" :class="{ current: cell.current, weekend: cell.weekend, boundary: cell.boundary, folded: workdaysOnly && cell.weekend }"></span>
              </div>
              <div v-if="todayGeometry" class="yy-calendar-today-line" :style="{ left: `${todayGeometry.left + todayGeometry.width / 2}%` }" aria-hidden="true"><span>今天</span></div>
              <div v-if="hoverGeometry" class="yy-calendar-hover" :style="{ left: `${hoverGeometry.left}%`, width: `${hoverGeometry.width}%` }" aria-hidden="true"><Plus :size="15" /></div>
              <div v-if="creatingGeometry" ref="creatingSelection" class="yy-calendar-selection" :class="{ 'motion-paused': selectionMotionPaused }" :style="{ left: `${creatingGeometry.left}%`, width: `${creatingGeometry.width}%` }" aria-hidden="true"></div>
              <button
                v-for="entry in visiblePeriods"
                :key="entry.period.id"
                type="button"
                class="yy-calendar-period"
                :data-period-id="entry.period.id"
                :class="[`color-${entry.period.color}`, { selected: selectedID === entry.period.id, tiny: entry.geometry.width * axisWidth / 100 < 32, outside: entry.label.outside, 'clip-start': entry.geometry.clippedStart, 'clip-end': entry.geometry.clippedEnd }]"
                :style="{ left: `${entry.geometry.left}%`, width: `${entry.geometry.width}%`, top: `${headerHeight + 14 + entry.lane * 48}px` }"
                :data-tip="`${entry.period.title} · ${periodRangeLabel(entry.period)}${entry.period.note ? ` · ${entry.period.note}` : ''}`"
                @click="$event.detail === 0 && selectPeriod(entry.period)"
                @pointerdown="beginBar($event, entry.period, 'move')"
              >
                <span
                  v-if="!readonly && !entry.geometry.clippedStart && entry.geometry.width * axisWidth / 100 >= 32"
                  class="yy-calendar-resize start"
                  data-tip="调整起点"
                  @pointerdown.stop="beginBar($event, entry.period, 'start')"
                ></span>
                <span class="yy-calendar-period-text"><strong>{{ entry.period.title || '未命名事件' }}</strong><small v-if="entry.label.duration">{{ durationLabel(entry.period) }}</small></span>
                <span
                  v-if="!readonly && !entry.geometry.clippedEnd && entry.geometry.width * axisWidth / 100 >= 32"
                  class="yy-calendar-resize end"
                  data-tip="调整终点"
                  @pointerdown.stop="beginBar($event, entry.period, 'end')"
                ></span>
              </button>
              <Transition name="yy-calendar-feedback">
              <div v-if="creatingRange || (dragging && draft)" class="yy-calendar-drag-feedback" :class="{ creating: !!creatingRange }" :style="{ left: `${scrollLeft + viewportWidth / 2}px` }">
                <template v-if="creatingRange">{{ periodRangeLabel({ startDate: creatingRange.start, endDate: creatingRange.end, precision: grain }) }} · 松开创建</template>
                <template v-else-if="draft">{{ periodRangeLabel(draft) }} · {{ dayCountLabel(draft) }}</template>
              </div>
              </Transition>
            </div>
          </div>
        </div>

        <Transition name="yy-calendar-reveal">
        <div v-if="showList" class="yy-calendar-reveal">
        <div class="yy-calendar-list">
          <div class="yy-calendar-list-head"><label><Search :size="15" /><input v-model="listQuery" placeholder="搜索事件或标注" aria-label="搜索日历事件" /><button v-if="listQuery" type="button" aria-label="清空事件搜索" @click="listQuery = ''"><X :size="14" /></button></label><span>{{ listPeriods.length }} 个事件</span></div>
          <div class="yy-calendar-list-rows">
            <button v-for="period in listPeriods" :key="period.id" type="button" class="yy-calendar-list-row" :class="[`color-${period.color}`, { selected: selectedID === period.id }]" @click="selectPeriod(period)">
              <span class="yy-calendar-dot"></span><span class="yy-calendar-list-text"><strong>{{ period.title || '未命名事件' }}</strong><small>{{ periodRangeLabel(period) }} · {{ dayCountLabel(period) }}</small><span v-if="period.note">{{ period.note }}</span></span><span class="yy-calendar-status" :class="{ current: periodStatus(period) === '进行中' }">{{ periodStatus(period) }}</span><ChevronRight :size="15" />
            </button>
            <p v-if="!listPeriods.length" class="yy-calendar-list-empty">{{ listQuery ? '没有匹配的事件，试试其他关键词。' : '添加事件后，可以在这里快速查找和定位。' }}</p>
          </div>
        </div>
        </div>
        </Transition>
      </div>

    </section>
    </div>
    </Transition>
  </section>
  </Teleport>
  <Teleport to="body">
    <Transition name="yy-calendar-range-window">
    <div v-if="rangeDraft" class="yy-calendar-inspector-layer yy-calendar-range-layer" @pointerdown.self="closeDisplayRange" @wheel="containInspectorScroll" @touchmove="containInspectorScroll">
      <aside ref="rangeInspector" class="yy-calendar-inspector yy-calendar-range-popover" :style="rangePosition" :data-side="rangeSide" role="dialog" aria-modal="true" aria-label="日历显示范围" tabindex="-1" @keydown="onKey" @pointerdown.stop>
        <div class="yy-calendar-inspector-head"><strong>显示时间范围</strong><IconButton label="关闭显示范围" @click="closeDisplayRange"><X :size="17" /></IconButton></div>
        <div class="yy-calendar-inspector-body">
          <DateRangeField :start="rangeDraft.startDate" :end="rangeDraft.endDate" :precision="rangeDraft.precision" :workdays-only="workdaysOnly" allow-work-month precision-label="显示范围精度" @change="rangeDraft = $event" @invalid="displayRangeError = $event" @key="onKey" />
          <p class="yy-calendar-range-hint">时间轴只展示所选范围，按展示维度包含完整的起止年、月或日；“工作月”按每周三所在月份自动对齐周一至周五。范围外事件仍保留在事件列表中。</p>
        </div>
        <div class="yy-calendar-inspector-actions">
          <button type="button" class="yy-btn" @click="applyDisplayRange(true)">不限范围</button>
          <span class="yy-spacer"></span>
          <button type="button" class="yy-btn" @click="closeDisplayRange">取消</button>
          <button type="button" class="yy-btn primary" :disabled="!!displayRangeError" @click="applyDisplayRange()"><Save :size="15" />应用</button>
        </div>
        <p class="yy-calendar-shortcut">⌘/Ctrl + Enter 应用</p>
      </aside>
    </div>
    </Transition>
    <Transition name="yy-calendar-window">
    <div v-if="draft && !dragging" class="yy-calendar-inspector-layer" :class="{ docked: wideViewport && !readonly }" @pointerdown.self="closeDraft()" @wheel="containInspectorScroll" @touchmove="containInspectorScroll">
      <aside v-if="readonly" ref="inspector" class="yy-calendar-inspector yy-calendar-details" role="dialog" aria-modal="true" aria-label="事件详情" tabindex="-1" @keydown="onKey" @pointerdown.stop>
        <div class="yy-calendar-inspector-head"><strong>{{ draft.title }}</strong><IconButton label="关闭详情" @click="closeDraft(true)"><X :size="17" /></IconButton></div>
        <div class="yy-calendar-inspector-body">
          <div class="yy-calendar-detail-meta"><span class="yy-calendar-status" :class="{ current: periodStatus(draft) === '进行中' }">{{ periodStatus(draft) }}</span><span>{{ dayCountLabel(draft) }}</span></div>
          <p>{{ periodRangeLabel(draft) }}</p><p class="yy-calendar-note">{{ draft.note || '暂无标注' }}</p>
        </div>
      </aside>
      <aside v-else ref="inspector" class="yy-calendar-inspector" role="dialog" aria-modal="true" :aria-label="draft.id == null ? '新建事件' : '编辑事件'" data-mode-shortcut="Escape" tabindex="-1" @keydown="onKey" @pointerdown.stop>
        <div class="yy-calendar-inspector-head">
          <div><span>{{ draft.id == null ? '新建事件' : '编辑事件' }} <em>{{ draftDirty ? '待应用' : draft.id == null ? '' : '已应用' }}</em></span><small>{{ periodRangeLabel(draftAsPeriod()!) }} · {{ rangeError ? '' : dayCountLabel(draft) }}</small></div>
          <IconButton label="关闭" @click="closeDraft()"><X :size="17" /></IconButton>
        </div>

        <div class="yy-calendar-inspector-body">
          <label class="yy-calendar-field">
            <span>事件名称 <small>{{ [...draft.title].length }}/120</small></span>
            <input v-model="draft.title" name="calendar-title" class="yy-input" maxlength="120" placeholder="例如：专注学习、项目冲刺、休整" />
          </label>

          <DateRangeField :start="draft.startDate" :end="draft.endDate" :precision="draft.precision" :workdays-only="workdaysOnly" @change="changeDraftDates" @invalid="dateInputError = $event" @key="onKey" />
          <div class="yy-calendar-duration"><span>快捷时长</span><button v-for="amount in (draft.precision === 'day' ? [1, 7, 14, 30] : [1, 3, 6, 12])" :key="amount" type="button" @click="setDuration(amount)">{{ amount }}{{ draft.precision === 'year' ? '年' : draft.precision === 'month' ? '个月' : '天' }}</button></div>
          <p v-if="rangeError && (showValidation || draft.title.trim())" class="yy-calendar-field-error" role="status">{{ rangeError }}</p>

          <div class="yy-calendar-field">
            <span>颜色</span>
            <div class="yy-calendar-colors">
              <button v-for="color in colors" :key="color.value" type="button" :class="[`color-${color.value}`, { active: draft.color === color.value }]" :aria-label="color.label" :data-tip="color.label" @click="draft.color = color.value">
                <Check v-if="draft.color === color.value" :size="14" />
              </button>
            </div>
          </div>

          <label class="yy-calendar-field grow">
            <span>简单标注 <small>{{ [...draft.note].length }}/2000</small></span>
            <textarea v-model="draft.note" class="yy-input yy-textarea" maxlength="2000" rows="4" placeholder="记录这一阶段的重点、感受或背景。"></textarea>
          </label>
        </div>
        <div class="yy-calendar-inspector-actions">
          <button v-if="draft.id != null" type="button" class="yy-btn danger-text" @click="removeDraft"><Trash2 :size="15" />删除</button>
          <span class="yy-spacer"></span>
          <button type="button" class="yy-btn" @click="closeDraft()">取消</button>
          <IconButton v-if="draft.id != null" label="复制为新事件" @click="duplicateDraft"><Copy :size="15" /></IconButton>
          <button type="button" class="yy-btn primary" :disabled="!!rangeError || (draft.id != null && !draftDirty)" @click="saveDraft()"><Save :size="15" />应用</button>
        </div>
        <p class="yy-calendar-shortcut">⌘/Ctrl + Enter 应用 · 连按两次 Esc 保存并退出编辑</p>
      </aside>
    </div>
    </Transition>
  </Teleport>
  </div>
</template>

<style scoped>
.yy-calendar-reveal { display: grid; grid-template-rows: 1fr; }
.yy-calendar-reveal > * { min-height: 0; overflow: hidden; }
.yy-calendar-reveal-enter-active, .yy-calendar-reveal-leave-active { overflow: hidden; transition: grid-template-rows .18s cubic-bezier(.22, .8, .25, 1), opacity .14s ease; }
.yy-calendar-reveal-enter-from, .yy-calendar-reveal-leave-to { grid-template-rows: 0fr; opacity: 0; }
.yy-calendar-reveal-leave-active { pointer-events: none; }
.yy-calendar-workspace { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; align-items: start; }
.yy-calendar-main { min-width: 0; border: 1px solid var(--yy-border); border-radius: 12px; background: var(--yy-bg); }
.yy-calendar-segments { position: relative; display: inline-flex; flex: none; padding: 3px; border-radius: 8px; background: var(--yy-bg-muted); }
.yy-calendar-segments::before { content: ''; position: absolute; left: 3px; top: 3px; width: 40px; height: 28px; border-radius: 6px; background: var(--yy-bg); box-shadow: 0 1px 4px #00000012; transform: translateX(calc(var(--segment-index) * 40px)); transition: transform .18s cubic-bezier(.22, .8, .25, 1); }
.yy-calendar-segments button { position: relative; width: 40px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--yy-text-2); cursor: pointer; }
.yy-calendar-segments button.active { color: var(--yy-text); font-weight: 600; }
.yy-calendar-grain-setting { display: inline-flex; flex: none; align-items: center; gap: 5px; }
.yy-calendar-grain-setting > span { color: var(--yy-text-3); font-size: 11px; white-space: nowrap; }
.yy-calendar-zoom { display: inline-flex; flex: none; align-items: center; gap: 2px; }
.yy-calendar-window { grid-column: 2; grid-row: 1; justify-self: center; color: var(--yy-text-2); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.yy-calendar-list-toggle.active { background: var(--yy-primary-soft); color: var(--yy-primary); }
.yy-calendar-workdays.active, .yy-calendar-workweeks.active { background: var(--yy-primary-soft); color: var(--yy-primary); border-color: transparent; }
.yy-calendar-new { color: var(--yy-primary); }
.yy-calendar-frame { position: relative; overflow: hidden; border-radius: 0 0 12px 12px; }
.yy-calendar-edge { position: absolute; z-index: 8; top: 50%; display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 1px solid var(--yy-border); border-radius: 50%; background: var(--yy-bg); color: var(--yy-text-2); box-shadow: 0 2px 10px #0000001f; cursor: pointer; transform: translateY(-50%); }
.yy-calendar-edge:hover { border-color: var(--yy-primary); color: var(--yy-primary); }
.yy-calendar-edge.start { left: 8px; }
.yy-calendar-edge.end { right: 8px; }
.yy-calendar-edge-enter-active, .yy-calendar-edge-leave-active { transition: opacity .14s ease, translate .14s cubic-bezier(.22, .8, .25, 1); }
.yy-calendar-edge-enter-from, .yy-calendar-edge-leave-to { opacity: 0; }
.yy-calendar-edge.start.yy-calendar-edge-enter-from, .yy-calendar-edge.start.yy-calendar-edge-leave-to { translate: -5px 0; }
.yy-calendar-edge.end.yy-calendar-edge-enter-from, .yy-calendar-edge.end.yy-calendar-edge-leave-to { translate: 5px 0; }
.yy-calendar-scroll { overflow: auto hidden; overscroll-behavior-x: contain; scrollbar-width: none; overflow-anchor: none; }
.yy-calendar-scroll.scrolls-y { overflow: auto; overscroll-behavior: contain; }
.yy-calendar-scroll::-webkit-scrollbar { display: none; }
.yy-calendar-timeline { position: relative; isolation: isolate; overflow: clip; touch-action: pan-x pan-y; user-select: none; cursor: crosshair; }
.yy-calendar-header { position: sticky; top: 0; z-index: 4; background: var(--yy-bg-muted); }
.yy-calendar-weeks { display: grid; grid-template-columns: var(--calendar-week-columns); height: 24px; border-bottom: 1px solid color-mix(in srgb, var(--yy-border) 75%, transparent); background: var(--yy-bg); }
.yy-calendar-week { display: flex; align-items: center; justify-content: center; gap: 6px; min-width: 0; padding: 0 6px; border: 0; border-left: 1px solid var(--yy-border-strong); background: transparent; color: var(--yy-text-2); font: inherit; font-size: 11px; cursor: pointer; }
.yy-calendar-week:first-child { border-left: 0; }
.yy-calendar-week:hover { background: var(--yy-bg-hover); }
.yy-calendar-week.current { background: color-mix(in srgb, var(--yy-primary-soft) 55%, transparent); color: var(--yy-primary); }
.yy-calendar-week-badge { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; font-variant-numeric: tabular-nums; }
.yy-calendar-week.month-start .yy-calendar-week-badge { padding: 1px 6px; border-radius: 5px; background: var(--yy-primary-soft); color: var(--yy-primary); font-weight: 650; }
.yy-calendar-week small { flex: none; color: var(--yy-text-3); font-size: 10px; font-variant-numeric: tabular-nums; }
.yy-calendar-week.narrow small { display: none; }
.yy-calendar-week-gap { display: flex; align-items: center; justify-content: center; min-width: 0; overflow: hidden; border-left: 1px solid color-mix(in srgb, var(--yy-border) 72%, transparent); background: color-mix(in srgb, var(--yy-bg-muted) 62%, transparent); color: var(--yy-text-4); font-size: 10px; white-space: nowrap; }
.yy-calendar-week-gap.folded { border-inline: 1px dashed color-mix(in srgb, var(--yy-primary) 18%, var(--yy-border)); background: linear-gradient(90deg, var(--yy-bg-muted), var(--yy-bg-active), var(--yy-bg-muted)); }
.yy-calendar-ruler, .yy-calendar-grid { display: grid; grid-template-columns: var(--calendar-columns); }
.yy-calendar-ruler { height: 58px; border-bottom: 1px solid var(--yy-border); background: var(--yy-bg-muted); }
.yy-calendar-cell { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-width: 0; padding: 0; border: 0; border-left: 1px solid var(--yy-border); background: transparent; color: var(--yy-text-3); font: inherit; font-size: 10px; line-height: 1.25; cursor: pointer; }
.yy-calendar-cell:hover { background: var(--yy-bg-hover); }
.yy-calendar-cell:first-child { border-left: 0; }
.yy-calendar-cell strong { color: var(--yy-text-2); font-size: 12px; font-weight: 550; font-variant-numeric: tabular-nums; }
.yy-calendar-cell strong, .yy-calendar-cell span { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.yy-calendar-timeline.compact .yy-calendar-cell strong { font-size: 11px; }
.yy-calendar-cell.current { background: var(--yy-primary-soft); }
.yy-calendar-cell.current strong { color: var(--yy-primary); }
.yy-calendar-cell.weekend { background: color-mix(in srgb, var(--yy-bg-active) 48%, transparent); }
.yy-calendar-cell.boundary { border-left-color: var(--yy-border-strong); }
.yy-calendar-cell.folded { position: relative; background: linear-gradient(90deg, var(--yy-bg-muted), var(--yy-bg-active), var(--yy-bg-muted)); color: var(--yy-text-4); }
.yy-calendar-cell.folded:hover, .yy-calendar-cell.folded.current { background: var(--yy-primary-soft); color: var(--yy-primary); }
.yy-calendar-weekend-mark { position: relative; flex: none; width: 7px; height: 13px; overflow: visible !important; animation: yy-calendar-weekend-in .18s ease-out; }
.yy-calendar-weekend-mark::before, .yy-calendar-weekend-mark::after { content: ''; position: absolute; top: 0; bottom: 0; width: 1px; background: currentColor; transform: skewX(-18deg); }
.yy-calendar-weekend-mark::before { left: 1px; }
.yy-calendar-weekend-mark::after { right: 1px; }
@keyframes yy-calendar-weekend-in { from { opacity: 0; scale: 1.6 1; } to { opacity: 1; scale: 1; } }
.yy-calendar-grid { position: absolute; z-index: -1; inset: var(--calendar-header-height, 58px) 0 0; pointer-events: none; }
.yy-calendar-grid span { border-left: 1px solid color-mix(in srgb, var(--yy-border) 72%, transparent); }
.yy-calendar-grid span.current { background: color-mix(in srgb, var(--yy-primary-soft) 45%, transparent); }
.yy-calendar-grid span.weekend { background: color-mix(in srgb, var(--yy-bg-muted) 62%, transparent); }
.yy-calendar-grid span.boundary { border-left-color: var(--yy-border-strong); }
.yy-calendar-grid span.folded { border-inline: 1px dashed color-mix(in srgb, var(--yy-primary) 18%, var(--yy-border)); background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--yy-bg-active) 70%, transparent), transparent), repeating-linear-gradient(135deg, transparent 0 5px, color-mix(in srgb, var(--yy-primary) 7%, transparent) 5px 6px); }
.yy-calendar-period { --period: #00a66a; --period-soft: #dff7ed; position: absolute; z-index: 2; display: flex; align-items: center; min-width: 9px; height: 38px; padding: 0 12px; overflow: clip; border: 1px solid color-mix(in srgb, var(--period) 38%, transparent); border-left: 3px solid var(--period); border-radius: 7px; background: color-mix(in srgb, var(--period) 12%, var(--yy-bg)); color: color-mix(in srgb, var(--period) 65%, var(--yy-text)); box-shadow: 0 2px 5px #0000000d; cursor: grab; text-align: left; transition: box-shadow .15s, background .15s; }
.yy-calendar-period:hover { z-index: 5; border-color: var(--period); box-shadow: 0 4px 12px #00000016; }
.yy-calendar-period:active { cursor: grabbing; }
.yy-calendar-period.tiny { padding: 0; border-left-width: 1px; }
.yy-calendar-period.tiny:not(.outside) .yy-calendar-period-text { display: none; }
.yy-calendar-period.selected { z-index: 4; border-color: var(--period); box-shadow: 0 0 0 2px color-mix(in srgb, var(--period) 24%, transparent), 0 4px 12px #00000016; }
.yy-calendar-period.clip-start { border-left-style: dashed; border-radius: 2px 7px 7px 2px; }
.yy-calendar-period.clip-end { border-right-style: dashed; border-radius: 7px 2px 2px 7px; }
.yy-calendar-period-text { position: sticky; left: 12px; display: flex; align-items: baseline; gap: 8px; min-width: 0; max-width: calc(100% - 2px); pointer-events: none; }
.yy-calendar-period-text strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 650; }
.yy-calendar-period-text small { flex: none; opacity: .72; font-size: 10px; font-variant-numeric: tabular-nums; }
/* Gantt-style label beside a bar too short for its title; lane packing reserves its width. */
.yy-calendar-period.outside { overflow: visible; }
.yy-calendar-period.outside .yy-calendar-period-text { position: absolute; top: 50%; left: calc(100% + 8px); width: max-content; max-width: none; translate: 0 -50%; color: var(--yy-text); pointer-events: auto; }
.yy-calendar-period.outside .yy-calendar-period-text strong { max-width: 240px; }
.yy-calendar-period.outside .yy-calendar-period-text small { color: var(--yy-text-3); opacity: 1; }
.yy-calendar-today-line { position: absolute; z-index: 1; top: var(--calendar-header-height, 58px); bottom: 0; width: 1px; background: color-mix(in srgb, var(--yy-primary) 45%, transparent); pointer-events: none; }
.yy-calendar-today-line span { position: absolute; left: 0; bottom: 5px; padding: 1px 6px; border-radius: 8px; background: var(--yy-primary-soft); color: var(--yy-primary); font-size: 10px; white-space: nowrap; transform: translateX(-50%); }
.yy-calendar-hover { position: absolute; z-index: 1; top: var(--calendar-header-height, 58px); bottom: 0; display: grid; place-items: center; border-radius: 7px; background: color-mix(in srgb, var(--yy-primary) 7%, transparent); color: color-mix(in srgb, var(--yy-primary) 70%, transparent); pointer-events: none; }
.readonly .yy-calendar-hover { display: none; }
.yy-calendar-drag-feedback { position: absolute; z-index: 7; bottom: 6px; padding: 5px 12px; border: 1px solid var(--yy-border); border-radius: 20px; background: var(--yy-bg); box-shadow: 0 3px 12px #0002; color: var(--yy-text); font-size: 12px; white-space: nowrap; pointer-events: none; transform: translateX(-50%); }
.yy-calendar-drag-feedback.creating { border-color: var(--yy-primary); background: var(--yy-primary); color: #fff; }
.yy-calendar-feedback-enter-active, .yy-calendar-feedback-leave-active { transition: opacity .12s ease, translate .12s cubic-bezier(.22, .8, .25, 1); }
.yy-calendar-feedback-enter-from, .yy-calendar-feedback-leave-to { opacity: 0; translate: 0 4px; }
.dragging .yy-calendar-period { transition: none; }
.yy-calendar-list { border-top: 1px solid var(--yy-border); }
.yy-calendar-list-head { display: flex; align-items: center; gap: 10px; padding: 12px; background: var(--yy-bg-muted); }
.yy-calendar-list-head > label { display: flex; align-items: center; gap: 7px; flex: 1; min-width: 0; color: var(--yy-text-3); }
.yy-calendar-list-head input { width: 100%; min-width: 0; padding: 4px 0; border: 0; background: transparent; color: var(--yy-text); font: inherit; }
.yy-calendar-list-head button { display: grid; place-items: center; padding: 5px; border: 0; background: transparent; color: var(--yy-text-3); cursor: pointer; }
.yy-calendar-list-head > span { color: var(--yy-text-3); font-size: 11px; white-space: nowrap; }
.yy-calendar-list-rows { max-height: 300px; overflow: auto; overscroll-behavior: contain; padding: 4px; }
.yy-calendar-list-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 10px; border: 0; border-radius: 7px; background: transparent; color: var(--yy-text); font: inherit; text-align: left; cursor: pointer; }
.yy-calendar-list-row:hover { background: var(--yy-bg-muted); }
.yy-calendar-list-row.selected { background: color-mix(in srgb, var(--period) 10%, var(--yy-bg)); }
.yy-calendar-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--period); }
.yy-calendar-list-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.yy-calendar-list-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.yy-calendar-list-text strong { font-size: 12px; font-weight: 600; }
.yy-calendar-list-text small, .yy-calendar-list-text > span { color: var(--yy-text-3); font-size: 11px; }
.yy-calendar-list-row > .lucide { color: var(--yy-text-4); flex: none; }
.yy-calendar-status { flex: none; padding: 2px 7px; border-radius: 10px; background: var(--yy-bg-muted); color: var(--yy-text-3); font-size: 10px; white-space: nowrap; }
.yy-calendar-status.current, .yy-calendar-current-count { background: var(--yy-primary-soft); color: var(--yy-primary); }
.yy-calendar-current-count { padding: 2px 7px; border-radius: 10px; font-size: 10px; white-space: nowrap; }
.yy-calendar-detail-meta { display: flex; align-items: center; gap: 8px; margin-top: 14px; color: var(--yy-text-3); font-size: 11px; }
.yy-calendar-list-empty { padding: 16px 10px; color: var(--yy-text-3); text-align: center; font-size: 12px; }
.yy-calendar-list-toggle.active { background: var(--yy-primary-soft); color: var(--yy-primary); border-color: transparent; }
.yy-calendar-duration { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; margin-top: 9px; }
.yy-calendar-duration > span { margin-right: 4px; color: var(--yy-text-3); font-size: 10px; }
.yy-calendar-duration button { padding: 3px 7px; border: 1px solid var(--yy-border); border-radius: 6px; background: var(--yy-bg); color: var(--yy-text-2); font: inherit; font-size: 10px; cursor: pointer; }
.yy-calendar-duration button:hover { border-color: var(--yy-primary); color: var(--yy-primary); }
.yy-calendar-inspector-head em { margin-left: 4px; color: var(--yy-text-3); font-size: 10px; font-weight: 400; font-style: normal; }
.yy-calendar-resize { position: absolute; top: 5px; bottom: 5px; width: 8px; border-radius: 3px; cursor: ew-resize; }
.yy-calendar-resize.start { left: 2px; }
.yy-calendar-resize.end { right: 2px; }
.yy-calendar-period:hover .yy-calendar-resize::after, .yy-calendar-period.selected .yy-calendar-resize::after { content: ''; position: absolute; left: 3px; top: 5px; bottom: 5px; width: 2px; border-radius: 1px; background: var(--period); opacity: .55; }
.yy-calendar-selection { position: absolute; z-index: 6; top: var(--calendar-header-height, 58px); bottom: 0; border: 1px dashed var(--yy-primary); background: color-mix(in srgb, var(--yy-primary) 8%, transparent); pointer-events: none; transition: left .09s cubic-bezier(.22, .8, .25, 1), width .09s cubic-bezier(.22, .8, .25, 1); }
.yy-calendar-selection.motion-paused { transition: none; }
.yy-calendar-inspector-layer { position: fixed; z-index: 84; inset: 0; display: grid; place-items: center; padding: 16px; }
/* On wide screens the editor docks to the right so the timeline stays visible and draggable. */
.yy-calendar-inspector-layer.docked { display: block; padding: 0; pointer-events: none; }
.yy-calendar-inspector-layer.docked .yy-calendar-inspector { position: fixed; top: 16px; right: 16px; bottom: 16px; width: min(380px, calc(100vw - 32px)); max-height: none; pointer-events: auto; }
.yy-calendar-window-enter-active .yy-calendar-inspector, .yy-calendar-window-leave-active .yy-calendar-inspector { transition: translate .18s cubic-bezier(.22, .8, .25, 1), opacity .16s ease; }
.yy-calendar-inspector-layer.docked.yy-calendar-window-enter-from .yy-calendar-inspector, .yy-calendar-inspector-layer.docked.yy-calendar-window-leave-to .yy-calendar-inspector { translate: 12px 0; }
.yy-calendar-window-enter-active { transition: opacity .16s ease; }
.yy-calendar-window-leave-active { pointer-events: none; transition: opacity .1s ease; }
.yy-calendar-window-enter-from, .yy-calendar-window-leave-to { opacity: 0; }
.yy-calendar-inspector { display: flex; flex-direction: column; width: min(460px, 100%); min-width: 0; max-height: calc(100dvh - 32px); overflow: hidden; border: 1px solid var(--yy-border); border-radius: 16px; background: var(--yy-bg); box-shadow: 0 20px 70px #0003, 0 4px 16px #0001; font: 13px/1.5 var(--yy-font, sans-serif); color: var(--yy-text); }
.yy-calendar-inspector-body { min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 0 20px 18px; }
.yy-calendar-inspector-body > .yy-calendar-field:first-child { margin-top: 16px; }
.yy-calendar-inspector-head { display: flex; flex: none; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 16px 20px 13px; border-bottom: 1px solid var(--yy-border); }
.yy-calendar-inspector-head > div { min-width: 0; }
.yy-calendar-inspector-head span, .yy-calendar-inspector-head small { display: block; }
.yy-calendar-inspector-head span { font-weight: 650; }
.yy-calendar-inspector-head small { margin-top: 2px; overflow: hidden; color: var(--yy-text-3); font-size: 11px; text-overflow: ellipsis; white-space: nowrap; }
.yy-calendar-field { display: flex; flex-direction: column; gap: 5px; margin-top: 14px; }
.yy-calendar-field > span { display: flex; justify-content: space-between; color: var(--yy-text-2); font-size: 12px; }
.yy-calendar-field > span small { color: var(--yy-text-4); font-weight: 400; }
.yy-calendar-field-error { margin: 5px 0 0; color: var(--yy-danger); font-size: 11px; }
.yy-calendar-range-hint { margin: 14px 0 0; color: var(--yy-text-3); font-size: 11px; }
.yy-calendar-range-toggle.open { background: var(--yy-bg); border-color: var(--yy-border); color: var(--yy-primary); }
.yy-calendar-range-toggle.open[data-side="bottom"] { border-bottom-color: transparent; border-radius: 6px 6px 0 0; }
.yy-calendar-range-toggle.open[data-side="top"] { border-top-color: transparent; border-radius: 0 0 6px 6px; }
.yy-calendar-range-layer { display: block; padding: 0; }
.yy-calendar-range-popover { position: fixed; width: min(400px, calc(100vw - 16px)); max-height: min(var(--range-max-height, 100dvh), calc(100dvh - 16px)); overflow: visible; border-radius: 12px; box-shadow: 0 8px 28px #0002, 0 2px 8px #0001; transform-origin: calc(var(--range-join-left) + var(--range-join-width) / 2) top; }
.yy-calendar-range-popover[data-side="bottom"] { border-top-right-radius: var(--range-corner-radius); }
.yy-calendar-range-popover[data-side="top"] { border-bottom-right-radius: var(--range-corner-radius); transform-origin: calc(var(--range-join-left) + var(--range-join-width) / 2) bottom; }
.yy-calendar-range-popover::before { content: ''; position: absolute; left: var(--range-join-left); top: -1px; width: var(--range-join-width); height: 1px; background: var(--yy-bg); }
.yy-calendar-range-popover[data-side="top"]::before { top: auto; bottom: -1px; }
.yy-calendar-range-popover .yy-calendar-inspector-head { padding: 12px 16px 10px; }
.yy-calendar-range-popover .yy-calendar-inspector-body { padding: 0 16px 14px; }
.yy-calendar-range-popover .yy-calendar-inspector-actions { padding: 12px 16px 0; }
.yy-calendar-range-popover .yy-calendar-shortcut { margin: 8px 16px 12px; }
.yy-calendar-range-window-leave-active { pointer-events: none; transition: opacity .1s ease; }
.yy-calendar-range-window-leave-to { opacity: 0; }
.yy-calendar-colors { display: flex; flex-wrap: wrap; gap: 8px; }
.yy-calendar-colors button { --period: #00a66a; display: grid; place-items: center; width: 27px; height: 27px; padding: 0; border: 2px solid transparent; border-radius: 50%; background: var(--period); color: #fff; cursor: pointer; }
.yy-calendar-colors button.active { border-color: var(--yy-bg); box-shadow: 0 0 0 2px var(--period); }
.yy-calendar-colors button.active svg { animation: yy-calendar-check-in .14s cubic-bezier(.22, .8, .25, 1); }
@keyframes yy-calendar-check-in { from { opacity: 0; scale: .65; } to { opacity: 1; scale: 1; } }
.color-emerald { --period: #00a66a !important; --period-soft: #dff7ed !important; }
.color-blue { --period: #3b76d6 !important; --period-soft: #e5efff !important; }
.color-violet { --period: #7b61c9 !important; --period-soft: #eee9ff !important; }
.color-amber { --period: #c77a12 !important; --period-soft: #fff0d5 !important; }
.color-rose { --period: #cc5b78 !important; --period-soft: #fde8ee !important; }
.color-cyan { --period: #168ca5 !important; --period-soft: #ddf4f7 !important; }
.color-slate { --period: #69747d !important; --period-soft: #e9edef !important; }
.color-lime { --period: #6d9418 !important; --period-soft: #edf6d8 !important; }
.yy-calendar-field.grow textarea { min-height: 110px; max-height: 260px; }
.yy-calendar-inspector-actions { display: flex; flex: none; align-items: center; gap: 7px; padding: 14px 20px 0; border-top: 1px solid var(--yy-border); }
.yy-calendar-shortcut { flex: none; margin: 8px 20px 14px; color: var(--yy-text-4); font-size: 10px; text-align: right; }
@media (max-width: 650px) {
  .yy-calendar-main { border-radius: 10px; }
  .yy-calendar-inspector-layer { padding: 12px; }
  .yy-calendar-inspector { max-height: calc(100dvh - 24px); }
  .yy-calendar-inspector-head { padding: 14px 16px 12px; }
  .yy-calendar-inspector-body { padding: 0 16px 16px; }
  .yy-calendar-inspector-actions { padding: 12px 16px; }
  .yy-calendar-shortcut { display: none; }
}
.yy-calendar-width-frame { width: 100%; min-width: 0; }
.yy-calendar-panel { position: relative; width: 100%; padding: 0; margin: 0; container-type: inline-size; font: 13px/1.5 var(--yy-font, sans-serif); color: var(--yy-text); }
.yy-calendar-panel.is-selected { outline: 2px solid var(--yy-primary); outline-offset: 2px; border-radius: 8px; }
.yy-calendar-block-head { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: 6px; min-height: 40px; padding: 5px 6px; border: 1px solid var(--yy-border); border-bottom: 0; border-radius: 8px 8px 0 0; background: var(--yy-bg); }
.yy-calendar-heading { grid-column: 1; grid-row: 1; display: flex; min-width: 0; align-items: center; gap: 6px; }
.yy-calendar-width-handle { position: absolute; z-index: 9; top: 0; bottom: 0; width: 12px; cursor: ew-resize; touch-action: none; }
.yy-calendar-width-handle.left { left: -6px; }
.yy-calendar-width-handle.right { right: -6px; }
.yy-calendar-width-handle::after { content: ''; position: absolute; top: 50%; left: 4px; width: 4px; height: 36px; border-radius: 3px; background: var(--yy-primary); opacity: 0; transform: translateY(-50%); transition: opacity .12s ease; }
.yy-calendar-panel:hover .yy-calendar-width-handle::after { opacity: .35; }
.yy-calendar-width-handle:hover::after, .resizing .yy-calendar-width-handle::after { opacity: 1; }
.resizing { user-select: none; }
.yy-calendar-toggle { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 1px solid transparent; border-radius: var(--yy-radius-sm); background: none; color: var(--yy-text-3); cursor: pointer; }
.yy-calendar-toggle:hover { background: var(--yy-bg-hover); color: var(--yy-text-2); }
.yy-calendar-toggle svg { transition: transform .18s cubic-bezier(.22, .8, .25, 1); }
.collapsed .yy-calendar-toggle svg { transform: rotate(-90deg); }
.collapsed .yy-calendar-block-head { border-bottom: 1px solid var(--yy-border); border-radius: 8px; }
.yy-calendar-block-actions { grid-column: 3; grid-row: 1; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 4px; min-width: 0; max-width: 100%; }
.yy-calendar-block-actions > button { flex: none; }
.yy-calendar-heading > .lucide { color: var(--yy-primary); flex: none; }
.yy-calendar-title { flex: 1; min-width: 0; width: 0; height: 28px; padding: 0 4px; border: 0; background: transparent; color: var(--yy-text); font: inherit; font-weight: 650; }
.yy-calendar-title-button { text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.yy-calendar-block-count { color: var(--yy-text-3); font-size: 11px; white-space: nowrap; }
.yy-calendar-main { border-radius: 0 0 12px 12px; box-shadow: none; }
.yy-calendar-note { white-space: pre-wrap; overflow-wrap: anywhere; }
.readonly .yy-calendar-timeline, .readonly .yy-calendar-period { cursor: default; }
.yy-calendar-panel.expanded { position: fixed; z-index: 80; inset: 16px; width: auto; overflow: auto; padding: 20px; background: var(--yy-bg); border: 1px solid var(--yy-border); border-radius: 16px; box-shadow: 0 0 0 100vmax #0008; }
.yy-calendar-panel button:not(.yy-calendar-period):not(.yy-calendar-cell):not(.yy-calendar-list-row), .yy-calendar-inspector button { transition: background-color .12s ease, color .12s ease, border-color .12s ease, box-shadow .12s ease, scale .12s cubic-bezier(.22, .8, .25, 1); }
.yy-calendar-panel button:not(.yy-calendar-period):not(.yy-calendar-cell):not(.yy-calendar-list-row):not(:disabled):active, .yy-calendar-inspector button:not(:disabled):active { scale: .95; }
.yy-calendar-list-row, .yy-calendar-cell { transition: background-color .12s ease; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after, :deep(*), :deep(*::before), :deep(*::after) { transition: none !important; animation: none !important; }
}
@container (max-width: 1200px) {
  .yy-calendar-block-count { display: none; }
  .yy-calendar-current-count { display: none; }
  .yy-calendar-grain-setting > span { display: none; }
}
@container (max-width: 1000px) {
  .yy-calendar-panel:not(.readonly) .yy-calendar-block-actions { grid-column: 1 / -1; grid-row: 2; }
}
@container (max-width: 620px) {
  .yy-calendar-block-actions { grid-column: 1 / -1; grid-row: 2; }
}
@container (max-width: 420px) {
  .yy-calendar-block-head { grid-template-columns: minmax(0, 1fr); }
  .yy-calendar-heading { grid-column: 1; grid-row: 1; }
  .yy-calendar-window { grid-column: 1; grid-row: 2; }
  .yy-calendar-block-actions { grid-column: 1 !important; grid-row: 3 !important; }
}
</style>
