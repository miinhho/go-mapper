//go:build gomapperbench

package worker

import (
	"bufio"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

type tracePoint = int64

var traceOrigin = time.Now()

func traceNow() tracePoint { return time.Since(traceOrigin).Nanoseconds() }

// The dispatcher alone collects results. User goroutines only send local
// timestamps with their completion, including when a call outlives shutdown.
type traceLog struct {
	directory string
	rows      [][5]int64
}

func newTraceLog() traceLog {
	return traceLog{directory: os.Getenv("GO_MAPPER_BENCH_TRACE")}
}

func (log *traceLog) record(c completion, pickedUp, sent tracePoint) {
	if log.directory == "" {
		return
	}
	log.rows = append(log.rows, [5]int64{
		c.prepared - c.started,
		c.invoked - c.prepared,
		c.returned - c.invoked,
		pickedUp - c.returned,
		sent - pickedUp,
	})
}

func (log *traceLog) flush() (err error) {
	if log.directory == "" {
		return nil
	}
	file, err := os.OpenFile(filepath.Join(log.directory, "go.txt"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	out := bufio.NewWriter(file)
	for _, row := range log.rows {
		// prepare, dispatch, invoke, pickup, response (nanoseconds).
		if _, err := fmt.Fprintln(out, row[0], row[1], row[2], row[3], row[4]); err != nil {
			return err
		}
	}
	return out.Flush()
}
