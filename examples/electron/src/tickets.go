package tickets

import (
	"fmt"
	"sync/atomic"
)

var number atomic.Uint32

func NextTicket() string {
	return fmt.Sprintf("A%03d", number.Add(1))
}
