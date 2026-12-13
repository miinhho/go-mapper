package fixture

func Add(a, b int32) int32 { return a + b }

func EchoInts(values []int32) []int32 { return values }

func EchoBytes(data []byte) []byte { return data }

type Row struct {
	ID     int64   `json:"id"`
	Label  string  `json:"label"`
	Scores []int32 `json:"scores"`
}

func EchoRows(rows []*Row) []*Row { return rows }
