package codec

import (
	"math"
	"reflect"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

func TestTimeRoundTrip(t *testing.T) {
	conv, err := compileScalar("time", reflect.TypeFor[time.Time](), protoreflect.StringKind)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{
		"0001-01-01T00:00:00Z",
		"2024-02-29T12:34:56.000000001+05:45",
		"9999-12-31T23:59:59.999999999-03:30",
	} {
		var decoded time.Time
		if err := conv.decode(protoreflect.ValueOfString(text), reflect.ValueOf(&decoded).Elem(), 0); err != nil {
			t.Fatal(err)
		}
		encoded, err := conv.encode(reflect.ValueOf(decoded), encodePath{})
		if err != nil || encoded.String() != text {
			t.Fatalf("%s returned %s, %v", text, encoded.String(), err)
		}
	}
}

func TestInvalidTimestamps(t *testing.T) {
	for _, text := range []string{
		"2025-02-29T00:00:00Z",
		"2024-01-01T00:00:00",
		"2024-01-01T00:00:00.1234567891Z",
		"2024-01-01T00:00:00,123Z",
		"2024-01-01T00:00:00+24:00",
		"2024-01-01T00:00:00-01:60",
	} {
		if _, err := parseTime(text); err == nil {
			t.Errorf("accepted %q", text)
		}
	}
	for _, value := range []time.Time{
		time.Date(10000, 1, 1, 0, 0, 0, 0, time.UTC),
		time.Unix(0, 0).In(time.FixedZone("", -1)),
		time.Unix(0, 0).In(time.FixedZone("", 86400)),
	} {
		if _, err := encodeTime(value); err == nil {
			t.Errorf("accepted %s", value)
		}
	}
}

func TestDurationNanoseconds(t *testing.T) {
	conv, err := compileScalar("duration", reflect.TypeFor[time.Duration](), protoreflect.Int64Kind)
	if err != nil {
		t.Fatal(err)
	}
	for _, n := range []int64{math.MinInt64, 0, math.MaxInt64} {
		var duration time.Duration
		if err := conv.decode(protoreflect.ValueOfInt64(n), reflect.ValueOf(&duration).Elem(), 0); err != nil {
			t.Fatal(err)
		}
		encoded, err := conv.encode(reflect.ValueOf(duration), encodePath{})
		if err != nil || encoded.Int() != n {
			t.Fatalf("%d ns returned %v, %v", n, encoded, err)
		}
	}
}
