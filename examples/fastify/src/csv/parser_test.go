package csv

import (
	"slices"
	"testing"
)

func TestAnalyze(t *testing.T) {
	for _, tc := range []struct {
		name, content string
		rows          int32
	}{
		{"header only", "name,note", 0},
		{"quoted records", "\uFEFFname,note\r\nAda,\"first, second\"\r\nLin,\"a\nb\"\r\n", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Analyze(tc.content)
			if err != nil || got.Rows != tc.rows || !slices.Equal(got.Columns, []string{"name", "note"}) {
				t.Fatalf("Analyze returned %+v, %v", got, err)
			}
		})
	}
}

func TestInvalidCSV(t *testing.T) {
	for _, content := range []string{"", "a,b\n1", "a,b\n1,\"unfinished"} {
		if _, err := Analyze(content); err == nil {
			t.Errorf("expected error for %q", content)
		}
	}
}
