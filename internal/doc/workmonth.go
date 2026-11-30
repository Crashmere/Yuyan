package doc

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type WorkWeek struct {
	Year      int
	Month     int
	Week      int
	Monday    string
	Wednesday string
	Friday    string
	Sunday    string
}

var (
	workMonthRe    = regexp.MustCompile(`^(\d{4})-(\d{2})$`)
	weekHeadingRe  = regexp.MustCompile(`(?i)^W(\d+)$`)
	dayHeadingRe   = regexp.MustCompile(`^(?:(?:\d{1,2}/)?\d{1,2}\s*)?周[一二三四五六日]$`)
	monthSlashRe   = regexp.MustCompile(`^\d{1,2}/\d{1,2}\s*周`)
	weekdayNamesCN = [5]string{"周一", "周二", "周三", "周四", "周五"}
)

func ParseWorkMonth(value string) (int, int, bool) {
	m := workMonthRe.FindStringSubmatch(strings.TrimSpace(value))
	if m == nil {
		return 0, 0, false
	}
	year, _ := strconv.Atoi(m[1])
	month, _ := strconv.Atoi(m[2])
	if year < 1000 || year > 9999 || month < 1 || month > 12 {
		return 0, 0, false
	}
	return year, month, true
}

func mondayOfUTC(d time.Time) time.Time {
	offset := (int(d.Weekday()) + 6) % 7
	return d.AddDate(0, 0, -offset)
}

func firstWorkMondayUTC(year, month int) time.Time {
	first := time.Date(year, time.Month(month), 1, 0, 0, 0, 0, time.UTC)
	monday := mondayOfUTC(first)
	wednesday := monday.AddDate(0, 0, 2)
	if wednesday.Year() == year && int(wednesday.Month()) == month {
		return monday
	}
	return monday.AddDate(0, 0, 7)
}

func WorkWeekOf(d time.Time) WorkWeek {
	d = time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, time.UTC)
	monday := mondayOfUTC(d)
	wednesday := monday.AddDate(0, 0, 2)
	year, month := wednesday.Year(), int(wednesday.Month())
	first := firstWorkMondayUTC(year, month)
	week := int(monday.Sub(first)/(7*24*time.Hour)) + 1
	return WorkWeek{
		Year:      year,
		Month:     month,
		Week:      week,
		Monday:    monday.Format("2006-01-02"),
		Wednesday: wednesday.Format("2006-01-02"),
		Friday:    monday.AddDate(0, 0, 4).Format("2006-01-02"),
		Sunday:    monday.AddDate(0, 0, 6).Format("2006-01-02"),
	}
}

func WorkMonthBounds(year, month int) (string, string, []WorkWeek) {
	first := firstWorkMondayUTC(year, month)
	lastDay := time.Date(year, time.Month(month)+1, 0, 0, 0, 0, 0, time.UTC)
	lastMonday := mondayOfUTC(lastDay)
	if wed := lastMonday.AddDate(0, 0, 2); wed.Year() != year || int(wed.Month()) != month {
		lastMonday = lastMonday.AddDate(0, 0, -7)
	}
	weeks := make([]WorkWeek, 0, 5)
	for m, idx := first, 1; !m.After(lastMonday); m, idx = m.AddDate(0, 0, 7), idx+1 {
		weeks = append(weeks, WorkWeek{
			Year:      year,
			Month:     month,
			Week:      idx,
			Monday:    m.Format("2006-01-02"),
			Wednesday: m.AddDate(0, 0, 2).Format("2006-01-02"),
			Friday:    m.AddDate(0, 0, 4).Format("2006-01-02"),
			Sunday:    m.AddDate(0, 0, 6).Format("2006-01-02"),
		})
	}
	start := first.Format("2006-01-02")
	end := lastMonday.AddDate(0, 0, 4).Format("2006-01-02")
	if start < "1000-01-01" {
		start = "1000-01-01"
	}
	if end > "9999-12-31" {
		end = "9999-12-31"
	}
	return start, end, weeks
}

func FormatWorkMonthTitle(pattern string, year, month int) string {
	pattern = strings.TrimSpace(pattern)
	if pattern == "" {
		pattern = "{YYYY}年{M}月"
	}
	r := strings.NewReplacer(
		"{YYYY}", fmt.Sprintf("%04d", year),
		"{MM}", fmt.Sprintf("%02d", month),
		"{M}", strconv.Itoa(month),
	)
	return r.Replace(pattern)
}

func cloneAny(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = cloneAny(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = cloneAny(val)
		}
		return out
	default:
		return x
	}
}

func cloneNode(n Node) Node {
	out := Node{Type: n.Type, Text: n.Text}
	if n.Attrs != nil {
		out.Attrs = cloneAny(n.Attrs).(map[string]any)
	}
	if n.Content != nil {
		out.Content = make([]Node, len(n.Content))
		for i, child := range n.Content {
			out.Content[i] = cloneNode(child)
		}
	}
	if n.Marks != nil {
		out.Marks = make([]Mark, len(n.Marks))
		for i, m := range n.Marks {
			mark := Mark{Type: m.Type}
			if m.Attrs != nil {
				mark.Attrs = cloneAny(m.Attrs).(map[string]any)
			}
			out.Marks[i] = mark
		}
	}
	return out
}

func headingLevel(n Node) int {
	if n.Attrs == nil {
		return 1
	}
	switch v := n.Attrs["level"].(type) {
	case int:
		return v
	case int64:
		return int(v)
	case float64:
		return int(v)
	}
	return 1
}

func headingText(n Node) string {
	return strings.TrimSpace(PlainText(n))
}

func isEmptyParagraph(n Node) bool {
	return n.Type == "paragraph" && len(n.Content) == 0
}

func makeHeading(level int, text string) Node {
	if level < 1 {
		level = 1
	}
	if level > 6 {
		level = 6
	}
	return Node{
		Type:    "heading",
		Attrs:   map[string]any{"level": float64(level)},
		Content: []Node{{Type: "text", Text: text}},
	}
}

func emptyDayBodyFor(kind string) Node {
	switch kind {
	case "taskList":
		return Node{
			Type: "taskList",
			Content: []Node{{
				Type:    "taskItem",
				Attrs:   map[string]any{"checked": false},
				Content: []Node{{Type: "paragraph"}},
			}},
		}
	case "orderedList":
		return Node{
			Type:    "orderedList",
			Attrs:   map[string]any{"start": float64(1)},
			Content: []Node{{Type: "listItem", Content: []Node{{Type: "paragraph"}}}},
		}
	case "paragraph":
		return Node{Type: "paragraph"}
	default:
		return Node{
			Type:    "bulletList",
			Content: []Node{{Type: "listItem", Content: []Node{{Type: "paragraph"}}}},
		}
	}
}

type weekTemplateLayout struct {
	found         bool
	startIdx      int
	endIdx        int
	weekLevel     int
	dayLevel      int
	useMonthSlash bool
	dayBodyKind   string
}

func inspectWeekLayout(blocks []Node) weekTemplateLayout {
	layout := weekTemplateLayout{
		weekLevel:   1,
		dayLevel:    2,
		dayBodyKind: "bulletList",
	}
	for i, b := range blocks {
		if b.Type == "heading" && weekHeadingRe.MatchString(headingText(b)) {
			layout.found = true
			layout.startIdx = i
			layout.weekLevel = headingLevel(b)
			if layout.weekLevel < 6 {
				layout.dayLevel = layout.weekLevel + 1
			} else {
				layout.dayLevel = 6
			}
			break
		}
	}
	if !layout.found {
		return layout
	}
	layout.endIdx = len(blocks)
	seenDay := false
	for i := layout.startIdx; i < len(blocks); i++ {
		b := blocks[i]
		if b.Type == "heading" {
			text := headingText(b)
			lvl := headingLevel(b)
			if weekHeadingRe.MatchString(text) {
				continue
			}
			if dayHeadingRe.MatchString(text) {
				if !seenDay {
					seenDay = true
					layout.dayLevel = lvl
					layout.useMonthSlash = monthSlashRe.MatchString(text)
					if i+1 < len(blocks) && blocks[i+1].Type != "heading" {
						switch blocks[i+1].Type {
						case "taskList", "orderedList", "bulletList", "paragraph":
							layout.dayBodyKind = blocks[i+1].Type
						}
					}
				}
				continue
			}
			if lvl <= layout.weekLevel {
				layout.endIdx = i
				break
			}
		}
	}
	// Preserve a single trailing empty paragraph at the end of the document.
	if layout.endIdx == len(blocks) && layout.endIdx > layout.startIdx && isEmptyParagraph(blocks[layout.endIdx-1]) {
		layout.endIdx--
	}
	return layout
}

func updateCalendarNodes(n *Node, fn func(attrs map[string]any)) int {
	count := 0
	if n.Type == "calendar" {
		if n.Attrs == nil {
			n.Attrs = map[string]any{}
		}
		if _, ok := n.Attrs["version"]; !ok {
			n.Attrs["version"] = float64(1)
		}
		if _, ok := n.Attrs["title"].(string); !ok {
			n.Attrs["title"] = "日历"
		}
		fn(n.Attrs)
		count++
	}
	for i := range n.Content {
		count += updateCalendarNodes(&n.Content[i], fn)
	}
	return count
}

func defaultCalendarNode(startDate, endDate string) Node {
	attrs := map[string]any{
		"version":      float64(1),
		"title":        "日历",
		"grain":        "day",
		"center":       startDate,
		"workdaysOnly": true,
		"workWeeks":    true,
		"periods":      []any{},
	}
	if startDate != "" && endDate != "" {
		attrs["displayRange"] = map[string]any{
			"startDate": startDate,
			"endDate":   endDate,
		}
	}
	return Node{Type: "calendar", Attrs: attrs}
}

// CleanWorkMonthTemplate strips transient calendar periods and weekly log entries from
// an existing monthly document so it can be stored as a reusable work-month template.
func CleanWorkMonthTemplate(root Node) Node {
	out := cloneNode(root)
	calCount := updateCalendarNodes(&out, func(attrs map[string]any) {
		attrs["grain"] = "day"
		attrs["center"] = ""
		attrs["workdaysOnly"] = true
		attrs["workWeeks"] = true
		attrs["periods"] = []any{}
		delete(attrs, "displayRange")
	})
	if calCount == 0 {
		out.Content = append([]Node{defaultCalendarNode("", "")}, out.Content...)
	}
	layout := inspectWeekLayout(out.Content)
	if layout.found {
		sample := make([]Node, 0, 1+5*2)
		sample = append(sample, makeHeading(layout.weekLevel, "W1"))
		for _, wd := range weekdayNamesCN {
			sample = append(sample, makeHeading(layout.dayLevel, wd), emptyDayBodyFor(layout.dayBodyKind))
		}
		next := make([]Node, 0, len(out.Content)-(layout.endIdx-layout.startIdx)+len(sample))
		next = append(next, out.Content[:layout.startIdx]...)
		next = append(next, sample...)
		next = append(next, out.Content[layout.endIdx:]...)
		out.Content = next
	}
	if len(out.Content) == 0 || !isEmptyParagraph(out.Content[len(out.Content)-1]) {
		out.Content = append(out.Content, Node{Type: "paragraph"})
	}
	return out
}

// InstantiateWorkMonth configures calendar blocks and generates W1..WN weekday sections
// for the requested (year, month) work month while keeping surrounding template sections.
func InstantiateWorkMonth(root Node, year, month int) Node {
	out := cloneNode(root)
	startDate, endDate, weeks := WorkMonthBounds(year, month)
	calCount := updateCalendarNodes(&out, func(attrs map[string]any) {
		attrs["grain"] = "day"
		attrs["center"] = startDate
		attrs["workdaysOnly"] = true
		attrs["workWeeks"] = true
		attrs["displayRange"] = map[string]any{
			"startDate": startDate,
			"endDate":   endDate,
		}
		attrs["periods"] = []any{}
	})
	if calCount == 0 {
		out.Content = append([]Node{defaultCalendarNode(startDate, endDate)}, out.Content...)
	}
	layout := inspectWeekLayout(out.Content)
	generated := make([]Node, 0, len(weeks)*(1+5*2))
	for _, w := range weeks {
		generated = append(generated, makeHeading(layout.weekLevel, fmt.Sprintf("W%d", w.Week)))
		mon, _ := time.Parse("2006-01-02", w.Monday)
		for d := 0; d < 5; d++ {
			day := mon.AddDate(0, 0, d)
			var label string
			if layout.useMonthSlash {
				label = fmt.Sprintf("%d/%d %s", int(day.Month()), day.Day(), weekdayNamesCN[d])
			} else {
				label = fmt.Sprintf("%d %s", day.Day(), weekdayNamesCN[d])
			}
			generated = append(generated, makeHeading(layout.dayLevel, label), emptyDayBodyFor(layout.dayBodyKind))
		}
	}
	if layout.found {
		next := make([]Node, 0, len(out.Content)-(layout.endIdx-layout.startIdx)+len(generated))
		next = append(next, out.Content[:layout.startIdx]...)
		next = append(next, generated...)
		next = append(next, out.Content[layout.endIdx:]...)
		out.Content = next
	} else {
		insertAt := len(out.Content)
		if insertAt > 0 && isEmptyParagraph(out.Content[insertAt-1]) {
			insertAt--
		}
		next := make([]Node, 0, len(out.Content)+len(generated))
		next = append(next, out.Content[:insertAt]...)
		next = append(next, generated...)
		next = append(next, out.Content[insertAt:]...)
		out.Content = next
	}
	if len(out.Content) == 0 || !isEmptyParagraph(out.Content[len(out.Content)-1]) {
		out.Content = append(out.Content, Node{Type: "paragraph"})
	}
	return out
}
