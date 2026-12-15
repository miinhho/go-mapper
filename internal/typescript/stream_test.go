package typescript

import (
	"strings"
	"testing"
)

func TestStreamingDeclarations(t *testing.T) {
	source := analyzeSource(t, `package rows
import ("context"; "iter")
type Row struct{ N int32 }
type Rows = iter.Seq[Row]
func List() Rows { return nil }
func Read(ctx context.Context) (iter.Seq2[*Row,error],error) { return nil,nil }
func Work(ctx context.Context, progress func(int32), n int32, rest ...string) (bool,error) { return true,nil }
func Invalid() iter.Seq2[string,int] { return nil }
func Request(func(int32) bool) {}
func Many(func(),func(string)) {}
func Unsupported(func(...string)) {}
func Mixed(report func(current, total int32)) iter.Seq[int] { return nil }
`)
	if len(source.Unsupported) != 3 || len(source.Functions) != 5 {
		t.Fatalf("unexpected unsupported exports: %v", source.Unsupported)
	}
	work := source.Functions[2]
	if len(work.Params) != 3 || work.Params[0].Kind != "callback" {
		t.Fatalf("wrong callback position or wire parameters: %+v", work)
	}
	text := Render(source).Text
	for _, want := range []string{
		"List(): globalThis.AsyncIterable<Row>",
		"Read(): globalThis.AsyncIterable<Row | null>",
		"Mixed(report: (current: $go.int32, total: $go.int32) => void): globalThis.AsyncIterable<$go.int>",
		"Work(progress: (arg0: $go.int32) => void, n: number, ...rest: globalThis.Array<string>): globalThis.Promise<boolean>",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %s in %s", want, text)
		}
	}
}
