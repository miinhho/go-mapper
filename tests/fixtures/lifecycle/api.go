package fixture

import (
    "os"
    "sync/atomic"
    "time"
)

func Echo(value Number) Number { return value }
func Value() int32 { return siblingValue() }
func PID() int32 { return int32(os.Getpid()) }

var waiting atomic.Bool

func Wait() bool {
    waiting.Store(true)
    time.Sleep(time.Minute)
    return true
}

func Waiting() bool { return waiting.Load() }
func Crash() bool { os.Exit(17); return false }
