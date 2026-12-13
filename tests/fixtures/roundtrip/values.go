package roundtrip

import "math"

type Record struct {
	Count int64
	Data  []byte
	Rows  map[string][]*int32
}

func Inspect(r Record) (Record, bool, int32, int64) {
	var sum int64
	for _, row := range r.Rows {
		for _, v := range row {
			if v != nil {
				sum += int64(*v)
			}
		}
	}
	return r, r.Data == nil, int32(len(r.Rows)), sum
}

// Observe input representations independently of the result codecs.
func Represent(text string, single float32, wide float64) ([]byte, uint32, uint64) {
	return []byte(text), math.Float32bits(single), math.Float64bits(wide)
}

func Restore(data []byte, single uint32, wide uint64) (string, float32, float64) {
	return string(data), math.Float32frombits(single), math.Float64frombits(wide)
}
