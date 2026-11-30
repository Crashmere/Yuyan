package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/Crashmere/Yuyan/internal/doc"
	"github.com/Crashmere/Yuyan/internal/render"
	"github.com/Crashmere/Yuyan/internal/store"
)

type templateEntry struct {
	ID        string                   `json:"id"`
	Name      string                   `json:"name"`
	Kind      string                   `json:"kind"`
	Revision  int64                    `json:"revision"`
	UpdatedAt string                   `json:"updatedAt"`
	Pinyin    string                   `json:"pinyin"`
	Snippet   string                   `json:"snippet"`
	WorkMonth *store.TemplateWorkMonth `json:"workMonth,omitempty"`
}

func (s *Server) templates(r *http.Request) (any, error) {
	items, err := s.store.Templates(r.Context())
	if err != nil {
		return nil, err
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].UpdatedAt > items[j].UpdatedAt })
	out := []templateEntry{}
	for _, t := range items {
		out = append(out, templateEntry{t.ID, t.Name, t.Kind, t.Revision, t.UpdatedAt, pinyinOf(t.Name), excerpt(doc.PlainText(t.Content)), t.WorkMonth})
	}
	return out, nil
}

func (s *Server) template(r *http.Request) (any, error) {
	t, err := s.store.Template(r.Context(), r.PathValue("id"))
	if err != nil {
		return nil, err
	}
	generatedTitle := ""
	if workMonth := strings.TrimSpace(r.URL.Query().Get("workMonth")); workMonth != "" {
		year, month, ok := doc.ParseWorkMonth(workMonth)
		if !ok {
			return nil, fmt.Errorf("%w: 工作月格式应为 YYYY-MM", store.ErrInvalid)
		}
		if t.WorkMonth == nil || !t.WorkMonth.Enabled || t.Kind != "document" {
			return nil, fmt.Errorf("%w: 该模板未启用按工作月生成", store.ErrInvalid)
		}
		t.Content = doc.InstantiateWorkMonth(t.Content, year, month)
		generatedTitle = doc.FormatWorkMonthTitle(t.WorkMonth.TitlePattern, year, month)
	}
	res := render.Render(t.Content, render.Options{BasePath: s.base, NoHeadingIDs: true})
	images, err := s.imageSizes(r, t.Content)
	if err != nil {
		return nil, err
	}
	return struct {
		store.Template
		HTML           string               `json:"html"`
		Images         map[string]imageSize `json:"images"`
		GeneratedTitle string               `json:"generatedTitle,omitempty"`
	}{t, res.HTML, images, generatedTitle}, nil
}

func (s *Server) apiCreateTemplate(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name           string                   `json:"name"`
		Kind           string                   `json:"kind"`
		Content        doc.Node                 `json:"content"`
		WorkMonth      *store.TemplateWorkMonth `json:"workMonth,omitempty"`
		CleanWorkMonth bool                     `json:"cleanWorkMonth,omitempty"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	if in.WorkMonth != nil && in.WorkMonth.Enabled && in.CleanWorkMonth {
		if in.Kind != "document" {
			return store.ErrInvalid
		}
		if data, err := in.Content.Marshal(); err == nil {
			if _, err := doc.Parse(data); err != nil {
				return store.ErrInvalid
			}
		} else {
			return err
		}
		in.Content = doc.CleanWorkMonthTemplate(in.Content)
	}
	t, err := s.store.CreateTemplate(r.Context(), in.Name, in.Kind, in.Content, in.WorkMonth)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusCreated, t)
	return nil
}

func (s *Server) apiChangeTemplate(w http.ResponseWriter, r *http.Request) error {
	var in struct {
		Name           string          `json:"name"`
		WorkMonth      json.RawMessage `json:"workMonth"`
		CleanWorkMonth bool            `json:"cleanWorkMonth,omitempty"`
		BaseRevision   int64           `json:"baseRevision"`
	}
	if err := readJSON(w, r, &in); err != nil {
		return err
	}
	var wm *store.TemplateWorkMonth
	setWorkMonth := len(in.WorkMonth) > 0
	if setWorkMonth && string(in.WorkMonth) != "null" {
		var parsed store.TemplateWorkMonth
		if err := json.Unmarshal(in.WorkMonth, &parsed); err != nil {
			return store.ErrInvalid
		}
		wm = &parsed
	}
	t, err := s.store.ChangeTemplate(r.Context(), r.PathValue("id"), in.Name, wm, setWorkMonth, in.CleanWorkMonth, in.BaseRevision, r.Method == http.MethodDelete)
	if errors.Is(err, store.ErrConflict) {
		writeJSON(w, http.StatusConflict, apiError{Error: "conflict", Message: "模板已在别处修改，请刷新后重试"})
		return nil
	}
	if err != nil {
		return err
	}
	if r.Method == http.MethodDelete {
		w.WriteHeader(http.StatusNoContent)
	} else {
		writeJSON(w, http.StatusOK, t)
	}
	return nil
}
