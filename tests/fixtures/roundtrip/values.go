package roundtrip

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
