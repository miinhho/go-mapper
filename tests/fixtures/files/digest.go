package files

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
)

type Digest struct {
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

func FileDigest(path string) (Digest, error) {
	file, err := os.Open(path)
	if err != nil {
		return Digest{}, err
	}
	defer file.Close()

	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err != nil {
		return Digest{}, err
	}
	return Digest{Size: size, SHA256: hex.EncodeToString(hash.Sum(nil))}, nil
}
