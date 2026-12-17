package mapper

import (
	"encoding/json"
	"errors"
	"io"

	"github.com/miinhho/go-mapper/internal/analyzer"
)

func ServeEditor(input io.Reader, output io.Writer) error {
	decoder, encoder := json.NewDecoder(input), json.NewEncoder(output)
	var session analyzer.Loader
	for {
		var req struct {
			File    string
			Content *string
		}
		if err := decoder.Decode(&req); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		result, err := declarations(&session, req.File, req.Content)
		if err != nil {
			result = map[string]string{"error": err.Error()}
		}
		if err := encoder.Encode(result); err != nil {
			return err
		}
	}
}
