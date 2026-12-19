package batch

import "time"

func EchoDelay(delay time.Duration) time.Duration { return delay }

func RecordBatch(delay *time.Duration, items ...int32) error { return nil }
