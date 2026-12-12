package csv

import (
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"strings"
)

type Summary struct {
	Columns []string `json:"columns"`
	Rows    int32    `json:"rows"`
}

// Analyze reads the first record as column names and counts subsequent records.
func Analyze(content string) (Summary, error) {
	reader := csv.NewReader(strings.NewReader(strings.TrimPrefix(content, "\uFEFF")))
	header, err := reader.Read()
	if errors.Is(err, io.EOF) {
		return Summary{}, errors.New("invalid CSV: missing header")
	}
	if err != nil {
		return Summary{}, fmt.Errorf("invalid CSV: %w", err)
	}
	summary := Summary{Columns: header}
	for {
		_, err := reader.Read()
		if errors.Is(err, io.EOF) {
			return summary, nil
		}
		if err != nil {
			return Summary{}, fmt.Errorf("invalid CSV: %w", err)
		}
		summary.Rows++
	}
}
