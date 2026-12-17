package codec

import (
	"fmt"
	"regexp"
	"time"

	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

// time.Parse also accepts comma fractions, excess precision (truncating it)
// and nonstandard offsets. Restrict the spelling before checking the date.
var timestamp = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$`)

func parseTime(text string) (time.Time, error) {
	if !timestamp.MatchString(text) {
		return time.Time{}, fmt.Errorf("expected an RFC3339 timestamp with at most nine fractional digits")
	}
	return time.ParseInLocation(time.RFC3339Nano, text, time.UTC)
}

func encodeTime(t time.Time) (protoreflect.Value, error) {
	if _, offset := t.Zone(); offset%60 != 0 {
		return protoreflect.Value{}, fmt.Errorf("RFC3339 cannot represent a sub-minute zone offset")
	}
	text, err := t.MarshalText()
	if err != nil {
		return protoreflect.Value{}, err
	}
	return protoreflect.ValueOfString(string(text)), nil
}
