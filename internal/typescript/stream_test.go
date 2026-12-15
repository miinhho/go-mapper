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
func Many(func(string),func(string)) {}
func Mixed(func(string)) iter.Seq[int] { return nil }
`)
	if len(source.Unsupported) != 4 || len(source.Functions) != 3 {
		t.Fatalf("unexpected unsupported exports: %v", source.Unsupported)
	}
	work := source.Functions[2]
	if len(work.Params) != 2 || work.Stream == nil || work.Stream.Callback == nil || *work.Stream.Callback != 0 {
		t.Fatalf("wrong callback position or wire parameters: %+v", work)
	}
	text := Render(source).Text
	for _, want := range []string{
		"List(): globalThis.AsyncIterable<Row>",
		"Read(): globalThis.AsyncIterable<Row | null>",
		"Work(progress: (item: $go.int32) => void, n: number, ...rest: globalThis.Array<string>): globalThis.Promise<boolean>",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %s in %s", want, text)
		}
	}
}
