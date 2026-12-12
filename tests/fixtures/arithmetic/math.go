package math

import (
	"errors"
	"runtime"
)

func Add(a, b int32) int32 {
	return sum(a, b)
}

func Divide(a, b int32) (int32, error) {
	if b == 0 {
		return 0, errors.New("division by zero")
	}
	return a / b, nil
}

func GoVersion() string {
	return runtime.Version()
}

func EchoInt64(value int64) int64 {
	return value
}

func EchoSlice(values []int32) []int32 {
	return values
}
