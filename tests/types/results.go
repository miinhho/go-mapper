package batch

import "context"

type Request = context.Context
type Failure = error

func Gather(ctx Request, name string, values ...int32) (Reading, *int64, []byte, Failure) {
	return Reading{}, nil, []byte(name), ctx.Err()
}

func Check(ctx context.Context) error { return ctx.Err() }

func Split(value int32) (count Count, ok bool) { return Count(value), true }

func Misplaced(value string, ctx context.Context) string { return value }
