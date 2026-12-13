//go:build !gomapperbench

package worker

// Zero-sized fields and inlined no-ops keep tracing out of normal builds.
type tracePoint struct{}
type traceLog struct{}

func traceNow() tracePoint                                  { return tracePoint{} }
func newTraceLog() traceLog                                 { return traceLog{} }
func (*traceLog) record(completion, tracePoint, tracePoint) {}
func (*traceLog) flush() error                              { return nil }
