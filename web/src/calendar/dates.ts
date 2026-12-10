import type { CalendarDisplayRange, CalendarEntry, CalendarPrecision } from '../schema/calendar'

export interface CalendarCell {
  start: string
  end: string
  primary: string
  secondary: string
  current: boolean
  weekend: boolean
  boundary: boolean
  weight: number
}

export interface PeriodGeometry {
  left: number
  width: number
  clippedStart: boolean
  clippedEnd: boolean
}

export type DateRangeMode = CalendarPrecision | 'workMonth'

export interface WorkWeekInfo {
  year: number
  month: number
  week: number
  monday: string
  wednesday: string
  friday: string
  sunday: string
}

const DAY = 86_400_000
const WEEKEND_WEIGHT = .18

export function parseCalendarDate(value: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) throw new Error('invalid calendar date')
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  if (formatCalendarDate(date) !== value) throw new Error('invalid calendar date')
  return date
}

export function formatCalendarDate(date: Date): string {
  const year = String(date.getUTCFullYear()).padStart(4, '0')
  return `${year}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`
}

export function todayDate(): string {
  const now = new Date()
  const local = new Date(0)
  local.setUTCHours(0, 0, 0, 0)
  local.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate())
  return formatCalendarDate(local)
}

export function addDays(value: string, days: number): string {
  const date = parseCalendarDate(value)
  date.setUTCDate(date.getUTCDate() + days)
  return formatCalendarDate(date)
}

function mondayOf(value: string): string {
  const date = parseCalendarDate(value)
  return addDays(value, -((date.getUTCDay() + 6) % 7))
}

function firstWorkMonday(year: number, month: number): string {
  const first = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  const monday = mondayOf(first)
  const wednesday = parseCalendarDate(addDays(monday, 2))
  return wednesday.getUTCFullYear() === year && wednesday.getUTCMonth() + 1 === month ? monday : addDays(monday, 7)
}

export function workWeekInfo(value: string): WorkWeekInfo {
  const monday = mondayOf(value)
  const wednesday = addDays(monday, 2)
  const wed = parseCalendarDate(wednesday)
  const year = wed.getUTCFullYear()
  const month = wed.getUTCMonth() + 1
  const firstMonday = firstWorkMonday(year, month)
  const week = Math.round((parseCalendarDate(monday).getTime() - parseCalendarDate(firstMonday).getTime()) / (7 * DAY)) + 1
  return {
    year,
    month,
    week,
    monday,
    wednesday,
    friday: addDays(monday, 4),
    sunday: addDays(monday, 6),
  }
}

export function workMonthBounds(year: number, month: number): { start: string; end: string } {
  const start = firstWorkMonday(year, month)
  const lastDate = new Date(0)
  lastDate.setUTCHours(0, 0, 0, 0)
  lastDate.setUTCFullYear(year, month, 0)
  const monday = mondayOf(formatCalendarDate(lastDate))
  const wednesday = parseCalendarDate(addDays(monday, 2))
  const lastMonday = wednesday.getUTCFullYear() === year && wednesday.getUTCMonth() + 1 === month ? monday : addDays(monday, -7)
  const end = addDays(lastMonday, 4)
  return {
    start: start < '1000-01-01' ? '1000-01-01' : start,
    end: end > '9999-12-31' ? '9999-12-31' : end,
  }
}

export function workMonthRange(start: string, end: string): { startDate: string; endDate: string } {
  const first = start <= end ? start : end
  const last = start <= end ? end : start
  const a = parseCalendarDate(first), b = parseCalendarDate(last)
  return {
    startDate: workMonthBounds(a.getUTCFullYear(), a.getUTCMonth() + 1).start,
    endDate: workMonthBounds(b.getUTCFullYear(), b.getUTCMonth() + 1).end,
  }
}

export function matchWorkMonthRange(startDate: string, endDate: string): { startMonth: string; endMonth: string } | null {
  const startInfo = workWeekInfo(startDate)
  const endInfo = workWeekInfo(endDate)
  if (startInfo.year < 1000 || endInfo.year > 9999) return null
  const expectedStart = workMonthBounds(startInfo.year, startInfo.month).start
  const expectedEnd = workMonthBounds(endInfo.year, endInfo.month).end
  if (startDate !== expectedStart || endDate !== expectedEnd) return null
  return {
    startMonth: `${String(startInfo.year).padStart(4, '0')}-${String(startInfo.month).padStart(2, '0')}`,
    endMonth: `${String(endInfo.year).padStart(4, '0')}-${String(endInfo.month).padStart(2, '0')}`,
  }
}

export function workWeekCount(startDate: string, endDate: string): number {
  const start = parseCalendarDate(startDate).getTime()
  const end = parseCalendarDate(endDate).getTime()
  return Math.max(1, Math.round((end - start + 3 * DAY) / (7 * DAY)))
}

export function unitBounds(value: string, grain: CalendarPrecision): { start: string; end: string } {
  const date = parseCalendarDate(value)
  if (grain === 'year') {
    const year = date.getUTCFullYear()
    return { start: `${String(year).padStart(4, '0')}-01-01`, end: `${String(year).padStart(4, '0')}-12-31` }
  }
  if (grain === 'month') {
    const start = new Date(0)
    start.setUTCHours(0, 0, 0, 0)
    start.setUTCFullYear(date.getUTCFullYear(), date.getUTCMonth(), 1)
    const end = new Date(start)
    end.setUTCMonth(end.getUTCMonth() + 1, 0)
    return { start: formatCalendarDate(start), end: formatCalendarDate(end) }
  }
  const exact = formatCalendarDate(date)
  return { start: exact, end: exact }
}

export function addUnits(value: string, grain: CalendarPrecision, amount: number): string {
  const date = parseCalendarDate(unitBounds(value, grain).start)
  if (grain === 'year') date.setUTCFullYear(date.getUTCFullYear() + amount)
  else if (grain === 'month') date.setUTCMonth(date.getUTCMonth() + amount)
  else date.setUTCDate(date.getUTCDate() + amount)
  return formatCalendarDate(date)
}

export function windowCells(center: string, grain: CalendarPrecision, count = 96, range?: CalendarDisplayRange | null, workdaysOnly = false, workWeeks = false): CalendarCell[] {
  const first = unitBounds(range?.startDate ?? '1000-01-01', grain).start
  const last = unitBounds(range?.endDate ?? '9999-12-31', grain).end
  const span = periodSpan({ startDate: first, endDate: last }, grain)
  count = Math.min(count, Math.round(span.end - span.start))
  const before = Math.floor(count / 2)
  const latestStart = addUnits(last, grain, 1 - count)
  const start = [addUnits(center, grain, -before), first, latestStart].sort()[1]!
  const today = todayDate()
  const cells: CalendarCell[] = []
  for (let index = 0; index < count; index++) {
    const value = addUnits(start, grain, index)
    if (value.length > 10 || value > last) break
    const bounds = unitBounds(value, grain)
    const date = parseCalendarDate(bounds.start)
    let primary = ''
    let secondary = ''
    if (grain === 'year') primary = `${date.getUTCFullYear()}`
    else if (grain === 'month') {
      primary = `${date.getUTCMonth() + 1}月`
      secondary = `${date.getUTCFullYear()}`
    } else {
      primary = `${date.getUTCMonth() + 1}/${date.getUTCDate()}`
      secondary = ['日', '一', '二', '三', '四', '五', '六'][date.getUTCDay()]
    }
    const weekend = grain === 'day' && (date.getUTCDay() === 0 || date.getUTCDay() === 6)
    cells.push({
      ...bounds,
      primary,
      secondary,
      current: today >= bounds.start && today <= bounds.end,
      weekend,
      boundary: grain === 'year' || (grain === 'month' ? date.getUTCMonth() === 0 : workWeeks ? date.getUTCDay() === 1 : date.getUTCDate() === 1),
      weight: workdaysOnly && weekend ? WEEKEND_WEIGHT : 1,
    })
  }
  return cells
}

export function axisLength(cells: CalendarCell[]): number {
  return cells.reduce((length, cell) => length + cell.weight, 0)
}

export function dayPosition(value: string, cells: CalendarCell[]): number {
  if (!cells.length || value <= cells[0].start) return 0
  let position = 0
  for (const cell of cells) {
    if (value > cell.end) { position += cell.weight; continue }
    const cellStart = parseCalendarDate(cell.start).getTime()
    const span = ((parseCalendarDate(cell.end).getTime() + DAY) - cellStart) / DAY
    const offset = (parseCalendarDate(value).getTime() - cellStart) / DAY
    return position + offset / span * cell.weight
  }
  return position
}

export function dateAtPosition(position: number, cells: CalendarCell[]): string {
  const cell = cells.find((cell, index) => {
    if (position < cell.weight - 1e-9 || index === cells.length - 1) return true
    position -= cell.weight
    return false
  }) ?? cells.at(-1)!
  const days = (parseCalendarDate(cell.end).getTime() - parseCalendarDate(cell.start).getTime()) / DAY + 1
  return addDays(cell.start, Math.min(days - 1, Math.max(0, Math.floor(position / cell.weight * days))))
}

export function periodDays(period: Pick<CalendarEntry, 'startDate' | 'endDate'>, workdaysOnly = false): number {
  const start = parseCalendarDate(period.startDate)
  const days = (parseCalendarDate(period.endDate).getTime() - start.getTime()) / DAY + 1
  if (!workdaysOnly) return days
  let count = Math.floor(days / 7) * 5
  for (let offset = 0; offset < days % 7; offset++) {
    const weekday = (start.getUTCDay() + offset) % 7
    if (weekday !== 0 && weekday !== 6) count++
  }
  return count
}

export function periodDaysLabel(period: Pick<CalendarEntry, 'startDate' | 'endDate'>, workdaysOnly = false): string {
  return `${periodDays(period, workdaysOnly)} ${workdaysOnly ? '个工作日' : '天'}`
}

// Shift exact dates without JavaScript's end-of-month overflow (Jan 31 -> Feb 28).
function shiftDate(value: string, grain: CalendarPrecision, amount: number): string {
  if (grain === 'day') return addDays(value, amount)
  const day = parseCalendarDate(value).getUTCDate()
  const start = addUnits(value, grain === 'year' ? 'month' : grain, grain === 'year' ? amount * 12 : amount)
  if (start < '1000-01-01' || start > '9999-12-31' || start.length !== 10) return start
  return addDays(start, Math.min(day, parseCalendarDate(unitBounds(start, 'month').end).getUTCDate()) - 1)
}

export function adjustPeriod(period: CalendarEntry, grain: CalendarPrecision, amount: number, mode: 'move' | 'start' | 'end'): CalendarEntry {
  if (!amount) return { ...period }
  const shiftedStart = shiftDate(period.startDate, grain, amount)
  const shiftedEnd = shiftDate(period.endDate, grain, amount)
  if ([shiftedStart, shiftedEnd].some(date => date.length !== 10 || date < '1000-01-01' || date > '9999-12-31')) return { ...period }
  let startDate = period.startDate, endDate = period.endDate
  if (mode === 'move') {
    startDate = unitBounds(shiftedStart, period.precision).start
    if (period.precision === 'day') endDate = addDays(startDate, periodDays(period) - 1)
    else {
      const start = parseCalendarDate(period.startDate), next = parseCalendarDate(startDate)
      const units = period.precision === 'year' ? next.getUTCFullYear() - start.getUTCFullYear()
        : (next.getUTCFullYear() - start.getUTCFullYear()) * 12 + next.getUTCMonth() - start.getUTCMonth()
      const last = addUnits(period.endDate, period.precision, units)
      if (last.length !== 10 || last > '9999-12-31') return { ...period }
      endDate = unitBounds(last, period.precision).end
    }
  } else if (mode === 'start') startDate = unitBounds(shiftedStart, period.precision).start
  else endDate = unitBounds(shiftedEnd, period.precision).end
  if (startDate > endDate || endDate > '9999-12-31' || endDate.length !== 10) return { ...period }
  return { ...period, startDate, endDate }
}

// Narrowest bar, as a percentage of the rendered axis, so a short range stays visible and clickable.
export const minPeriodWidth = 0.18

export function periodGeometry(period: Pick<CalendarEntry, 'startDate' | 'endDate'>, cells: CalendarCell[]): PeriodGeometry | null {
  if (!cells.length || period.endDate < cells[0].start || period.startDate > cells.at(-1)!.end) return null
  const length = axisLength(cells)
  const start = dayPosition(period.startDate, cells)
  const end = period.endDate >= cells.at(-1)!.end ? length : dayPosition(addDays(period.endDate, 1), cells)
  return {
    left: start / length * 100,
    width: Math.max(minPeriodWidth, (end - start) / length * 100),
    clippedStart: period.startDate < cells[0].start,
    clippedEnd: period.endDate > cells.at(-1)!.end,
  }
}

// Absolute position of a day's start (or end) in grain units, independent of the rendered cell
// window, so pixel-based layout stays stable while the axis is recycled.
function dayEdge(value: string, grain: CalendarPrecision, after: boolean, workdaysOnly: boolean): number {
  const date = parseCalendarDate(value)
  const day = date.getTime() / DAY + (after ? 1 : 0)
  if (grain === 'day') {
    if (!workdaysOnly) return day
    // Monday-based weeks also cover pre-epoch dates; retain a narrow, reversible weekend span.
    const weeks = Math.floor((day + 3) / 7)
    const weekday = day + 3 - weeks * 7
    return weeks * (5 + 2 * WEEKEND_WEIGHT) + Math.min(weekday, 5) + Math.max(0, weekday - 5) * WEEKEND_WEIGHT
  }
  const bounds = unitBounds(value, grain)
  const start = parseCalendarDate(bounds.start).getTime() / DAY
  const span = parseCalendarDate(bounds.end).getTime() / DAY + 1 - start
  const unit = grain === 'year' ? date.getUTCFullYear() : date.getUTCFullYear() * 12 + date.getUTCMonth()
  return unit + (day - start) / span
}

// Exact inverse of dayEdge: maps a continuous grain-unit coordinate back to an ISO date.
export function dateFromUnit(unit: number, grain: CalendarPrecision, workdaysOnly = false): string {
  if (grain === 'year') {
    const year = Math.min(9999, Math.max(1000, Math.floor(unit)))
    return `${String(year).padStart(4, '0')}-01-01`
  }
  if (grain === 'month') {
    const total = Math.min(9999 * 12 + 11, Math.max(1000 * 12, Math.floor(unit)))
    const year = Math.floor(total / 12)
    const month = total - year * 12 + 1
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
  }
  const minDay = parseCalendarDate('1000-01-01').getTime() / DAY
  const maxDay = parseCalendarDate('9999-12-31').getTime() / DAY
  let day: number
  if (!workdaysOnly) {
    day = Math.floor(unit)
  } else {
    const weekWeight = 5 + 2 * WEEKEND_WEIGHT
    const weeks = Math.floor(unit / weekWeight)
    const rem = unit - weeks * weekWeight
    const weekday = rem < 5 ? Math.floor(rem) : Math.min(6, 5 + Math.floor((rem - 5) / WEEKEND_WEIGHT))
    day = weeks * 7 - 3 + weekday
  }
  return formatCalendarDate(new Date(Math.min(maxDay, Math.max(minDay, day)) * DAY))
}

export interface InitialViewportItem {
  barStart: number
  barEnd: number
  visualEnd: number
}

export interface InitialViewportInput {
  items: InitialViewportItem[]
  today: string
  fallbackCenter: string
  grain: CalendarPrecision
  workdaysOnly: boolean
  displayRange: CalendarDisplayRange | null
  viewportWidth: number
  unitWidth: number
  readonly: boolean
}

export interface InitialViewportResult {
  axisCenter: string
  // Target left edge in absolute grain units; null when a short bounded reading range fits the viewport.
  winStart: number | null
}

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function computeInitialViewport(input: InitialViewportInput): InitialViewportResult {
  const { items, today, fallbackCenter, grain, workdaysOnly, displayRange, viewportWidth, unitWidth, readonly } = input
  const viewUnits = viewportWidth / unitWidth
  const edgePad = Math.min(clampNum(viewportWidth * 0.06, 24, 64), viewportWidth * 0.12) / unitWidth
  const editRightPad = Math.min(clampNum(viewportWidth * 0.22, 72, 260), viewportWidth * 0.25) / unitWidth
  const leftPad = edgePad
  const rightPad = readonly ? edgePad : editRightPad
  const nearGap = 0.4 * viewUnits

  const todaySpan = periodSpan({ startDate: today, endDate: today }, grain, workdaysOnly)
  const todayMid = (todaySpan.start + todaySpan.end) / 2

  const rangeBounds = displayRange ? {
    startDate: unitBounds(displayRange.startDate, grain).start,
    endDate: unitBounds(displayRange.endDate, grain).end,
  } : null
  const rangeSpan = rangeBounds ? periodSpan(rangeBounds, grain, workdaysOnly) : null
  const rangeUnits = rangeSpan ? rangeSpan.end - rangeSpan.start : 0

  const axisStartDate = readonly && rangeBounds ? rangeBounds.startDate : '1000-01-01'
  const axisEndDate = readonly && rangeBounds ? rangeBounds.endDate : '9999-12-31'
  const globalStart = dayEdge('1000-01-01', grain, false, workdaysOnly)
  const globalEnd = dayEdge('9999-12-31', grain, true, workdaysOnly)

  const finalize = (winStart: number): InitialViewportResult => {
    let start = winStart
    if (readonly && rangeSpan) {
      start = clampNum(start, rangeSpan.start, Math.max(rangeSpan.start, rangeSpan.end - viewUnits))
    }
    start = clampNum(start, globalStart, Math.max(globalStart, globalEnd - viewUnits))
    let centerDate = dateFromUnit(start + viewUnits / 2, grain, workdaysOnly)
    if (centerDate < axisStartDate) centerDate = axisStartDate
    if (centerDate > axisEndDate) centerDate = axisEndDate
    return { axisCenter: centerDate, winStart: start }
  }

  // 1. Short displayRange (fits inside one viewport): fill in reading, frame intact in editing.
  if (rangeSpan && rangeUnits <= viewUnits + 1e-6) {
    if (readonly) return { axisCenter: rangeBounds!.startDate, winStart: null }
    const inRange = items.filter(it => it.barEnd > rangeSpan.start && it.barStart < rangeSpan.end)
    const hasAfterRange = items.some(it => it.barStart >= rangeSpan.end)
    const rangeRelevant = items.length === 0 || (inRange.length > 0 && !(todayMid > rangeSpan.end && hasAfterRange))
    if (rangeRelevant) {
      const frameEnd = inRange.reduce((end, it) => Math.max(end, it.visualEnd), rangeSpan.end)
      if (frameEnd - rangeSpan.start <= viewUnits) {
        return finalize((rangeSpan.start + frameEnd) / 2 - viewUnits / 2)
      }
      return finalize(rangeSpan.start - Math.min(leftPad, Math.max(0, (viewUnits - rangeUnits) / 2)))
    }
  }

  const scopeItems: InitialViewportItem[] = readonly && rangeSpan
    ? items.flatMap(it => {
      if (it.barEnd <= rangeSpan.start || it.barStart >= rangeSpan.end) return []
      const barStart = Math.max(it.barStart, rangeSpan.start)
      const barEnd = Math.min(it.barEnd, rangeSpan.end)
      const visualEnd = Math.min(Math.max(it.visualEnd, barEnd), rangeSpan.end)
      return [{ barStart, barEnd, visualEnd }]
    })
    : items

  // 2. Empty scope: center today (or range start when today is outside a long displayRange).
  if (!scopeItems.length) {
    if (rangeSpan) {
      if (todayMid >= rangeSpan.start && todayMid <= rangeSpan.end) {
        let start = todayMid - viewUnits / 2
        if (!readonly) start = clampNum(start, rangeSpan.start - leftPad, Math.max(rangeSpan.start - leftPad, rangeSpan.end + rightPad - viewUnits))
        return finalize(start)
      }
      return finalize(readonly ? rangeSpan.start : rangeSpan.start - leftPad)
    }
    const anchor = fallbackCenter || today
    const span = periodSpan({ startDate: anchor, endDate: anchor }, grain, workdaysOnly)
    return finalize((span.start + span.end) / 2 - viewUnits / 2)
  }

  let eStart = Infinity
  let eEnd = -Infinity
  let maxBarEnd = -Infinity
  let rightmost: InitialViewportItem = scopeItems[0]!
  for (const it of scopeItems) {
    if (it.barStart < eStart) eStart = it.barStart
    if (it.barEnd > maxBarEnd) maxBarEnd = it.barEnd
    if (it.visualEnd > eEnd || (it.visualEnd === eEnd && it.barStart > rightmost.barStart)) {
      eEnd = it.visualEnd
      rightmost = it
    }
  }

  const alignRight = (targetEnd: number, protect?: InitialViewportItem): number => {
    let start = targetEnd + rightPad - viewUnits
    if (protect && protect.barStart < start && (protect.barEnd - protect.barStart) < viewUnits - leftPad - edgePad) {
      start = Math.min(start, protect.barStart - leftPad)
    }
    return start
  }

  // Softly keep editing viewports from spilling far left past a long displayRange when all events live inside it.
  const softClampEditRange = (winStart: number): number => {
    if (readonly || !rangeSpan || rangeUnits <= viewUnits) return winStart
    if (eStart >= rangeSpan.start - 1e-6 && maxBarEnd <= rangeSpan.end + 1e-6 && winStart < rangeSpan.start - leftPad) {
      return rangeSpan.start - leftPad
    }
    return winStart
  }

  // 3. All events fit within one viewport: frame them (including today when it also fits).
  const todayAllowed = !readonly || !rangeSpan || (todayMid >= rangeSpan.start && todayMid <= rangeSpan.end)
  if (eEnd - eStart <= viewUnits) {
    const unionStart = Math.min(eStart, todaySpan.start)
    const unionEnd = Math.max(eEnd, todaySpan.end)
    const includeToday = todayAllowed && (unionEnd - unionStart <= viewUnits - leftPad - edgePad)
    const boxStart = includeToday ? unionStart : eStart
    const boxEnd = includeToday ? unionEnd : eEnd
    const centered = (boxStart + boxEnd) / 2 - viewUnits / 2
    const effectiveLeftPad = Math.min(leftPad, Math.max(0, (viewUnits - (boxEnd - boxStart)) / 2))
    const start = readonly
      ? centered
      : Math.min(boxStart - effectiveLeftPad, Math.max(centered, boxEnd + editRightPad - viewUnits))
    return finalize(softClampEditRange(start))
  }

  // 4. Events span more than one viewport: anchor relative to today.
  let winStart: number
  if (todayMid >= eStart && todayMid <= eEnd) {
    const minStart = eStart - leftPad
    const maxStart = Math.max(minStart, alignRight(eEnd, rightmost))
    winStart = clampNum(todayMid - viewUnits / 2, minStart, maxStart)
    const hasVisible = scopeItems.some(it => it.visualEnd > winStart && it.barStart < winStart + viewUnits)
    if (!hasVisible) {
      let nearest = scopeItems[0]!
      let bestDist = Infinity
      for (const it of scopeItems) {
        const dist = it.barEnd < todayMid ? todayMid - it.barEnd : it.barStart > todayMid ? it.barStart - todayMid : 0
        if (dist < bestDist) { bestDist = dist; nearest = it }
      }
      if (nearest.barEnd < todayMid) {
        let pastEnd = -Infinity
        let pastRightmost = nearest
        for (const it of scopeItems) {
          if (it.barEnd <= todayMid && (it.visualEnd > pastEnd || (it.visualEnd === pastEnd && it.barStart > pastRightmost.barStart))) {
            pastEnd = it.visualEnd
            pastRightmost = it
          }
        }
        winStart = alignRight(pastEnd, pastRightmost)
      } else {
        winStart = nearest.barStart - leftPad
      }
    }
  } else if (todayMid > eEnd) {
    if (todayAllowed && todaySpan.end - maxBarEnd <= nearGap) {
      winStart = Math.min(todaySpan.end + rightPad - viewUnits, maxBarEnd - Math.min(edgePad, 1))
    } else {
      winStart = alignRight(eEnd, rightmost)
    }
  } else {
    if (todayAllowed && eStart - todaySpan.start <= nearGap) {
      winStart = todaySpan.start - leftPad
    } else {
      winStart = eStart - leftPad
    }
  }
  return finalize(softClampEditRange(winStart))
}

export function periodSpan(period: Pick<CalendarEntry, 'startDate' | 'endDate'>, grain: CalendarPrecision, workdaysOnly = false): { start: number; end: number } {
  return { start: dayEdge(period.startDate, grain, false, workdaysOnly), end: dayEdge(period.endDate, grain, true, workdaysOnly) }
}

// Packs by occupied extent; the default is the date range itself, callers may widen the end
// (for example by a label drawn beside the bar).
export function assignPeriodLanes<T extends Pick<CalendarEntry, 'id' | 'startDate' | 'endDate'>>(
  periods: T[], extent: (period: T) => { start: number; end: number } = period => periodSpan(period, 'day'),
): { lanes: Map<number, number>; count: number } {
  const sorted = [...periods].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.id - b.id)
  const ends: number[] = []
  const lanes = new Map<number, number>()
  for (const period of sorted) {
    const span = extent(period)
    let lane = ends.findIndex((end) => end <= span.start)
    if (lane < 0) lane = ends.length
    ends[lane] = span.end
    lanes.set(period.id, lane)
  }
  return { lanes, count: ends.length }
}

export function periodDurationLabel(period: Pick<CalendarEntry, 'startDate' | 'endDate' | 'precision'>, workdaysOnly = false): string {
  if (period.precision === 'day') return periodDaysLabel(period, workdaysOnly)
  const start = parseCalendarDate(period.startDate), end = parseCalendarDate(period.endDate)
  const years = end.getUTCFullYear() - start.getUTCFullYear()
  if (period.precision === 'year') return `${years + 1} 年`
  return `${years * 12 + end.getUTCMonth() - start.getUTCMonth() + 1} 个月`
}

export function periodRangeLabel(period: Pick<CalendarEntry, 'startDate' | 'endDate' | 'precision'>): string {
  if (period.precision === 'year') return period.startDate.slice(0, 4) === period.endDate.slice(0, 4)
    ? `${period.startDate.slice(0, 4)}年`
    : `${period.startDate.slice(0, 4)}年 – ${period.endDate.slice(0, 4)}年`
  if (period.precision === 'month') {
    const startDate = parseCalendarDate(period.startDate)
    const endDate = parseCalendarDate(period.endDate)
    const start = `${startDate.getUTCFullYear()}年${startDate.getUTCMonth() + 1}月`
    const end = `${endDate.getUTCFullYear()}年${endDate.getUTCMonth() + 1}月`
    return start === end ? start : `${start} – ${end}`
  }
  return period.startDate === period.endDate ? period.startDate : `${period.startDate} – ${period.endDate}`
}

export function canonicalRange(start: string, end: string, grain: CalendarPrecision): { startDate: string; endDate: string } {
  const first = start <= end ? start : end
  const last = start <= end ? end : start
  return { startDate: unitBounds(first, grain).start, endDate: unitBounds(last, grain).end }
}
