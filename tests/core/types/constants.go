package batch

type State int32
type Tier string
type Color string

const (
	Pending State = iota
	Active
	private
)

const Premium Tier = "premium"
const Red Color = "red"
const Ready = true
const Max = 1<<64 - 1
const Unsupported = 1i

func SaveState(value State) State { return value }
func Choose(tier Tier) Tier       { return tier }
