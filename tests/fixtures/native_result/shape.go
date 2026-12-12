package nativeresult

import (
	"errors"
	"time"
)

type Count int64
type Labels = []string

type Item struct {
	Count Count  `json:"count"`
	Note  string `json:"note"`
}

type Result struct {
	Items  []Item  `json:"items"`
	Labels Labels  `json:"labels"`
	Counts []int64 `json:"counts"`
	Flags  []bool  `json:"flags"`
	Mask   []int32 `json:"mask"`
	Ready  bool    `json:"ready"`
	Native int     `json:"native"`
	hidden string
}

func Shape(labels Labels, counts []int64, flags []bool) Result {
	return Result{
		Items:  []Item{{Count: 1<<63 - 1}},
		Labels: labels,
		Counts: counts,
		Flags:  flags,
		Mask:   []int32{},
		hidden: "private field",
	}
}

func NativeCount(value int) int {
	return value
}

func NativeBounds() []int {
	maximum := int(^uint(0) >> 1)
	return []int{-maximum - 1, maximum}
}

func RoundTrip(input Result) (Result, error) {
	if input.Native < 0 {
		return Result{}, errors.New("native must be nonnegative")
	}
	input.Ready = true
	return input, nil
}

func Empty(value struct{}) struct{} {
	return value
}

func Clock() time.Time {
	return time.Now()
}
