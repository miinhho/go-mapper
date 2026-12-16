package batch

import (
	"context"
	"iter"
)

func Changes(ctx context.Context) iter.Seq[*int64] {
	return func(yield func(*int64) bool) {}
}

func Events() iter.Seq2[int32, error] {
	return func(yield func(int32, error) bool) {}
}

func Report(ctx context.Context, label string, progress func(int32), rest ...string) (int64, error) {
	progress(1)
	return 1, ctx.Err()
}

func Scan(start func(), prefix string, report func(done, total int32, file *string)) iter.Seq[int64] {
	return func(yield func(int64) bool) {
		start()
		report(0, 1, &prefix)
		yield(1)
	}
}

func Orders(order Order, report func(UserID, Order)) iter.Seq[Order] {
	return func(yield func(Order) bool) {
		report(order.User, order)
		yield(order)
	}
}

func RequiresReply(func(int32) bool) {}

func Register(handler func(Order) error) {}

func Transform(input iter.Seq[Order], lookup func(UserID) (*Order, string, error)) iter.Seq2[Order, error] {
	return nil
}
