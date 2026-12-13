package api

import (
	"crypto/sha256"
	"encoding/hex"
	"os"

	"github.com/miinhho/go-mapper/bench/fixture/groups/pool"
)

func PID() int32 { return int32(os.Getpid()) }

func OpenPool() bool {
	_, created := pool.Open()
	return created
}

func Work() string {
	var digest [32]byte
	for range 65536 {
		digest = sha256.Sum256(digest[:])
	}
	return hex.EncodeToString(digest[:])
}
