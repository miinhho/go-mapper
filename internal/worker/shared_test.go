package worker

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func sharedFixture(t *testing.T, fn func(context.Context, []byte) []byte) *sharedService {
	t.Helper()
	data := contract.Value{Kind: "bytes"}
	sig := contract.Signature{Name: "Echo", Params: []contract.Value{data}, Result: data, Context: true}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	s, err := compileShared([]binding.Function{{Signature: sig, Target: fn}}, schema)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func fillSlot(slot []byte, id uint32, data byte) {
	clear(slot[:headerSize])
	binary.LittleEndian.PutUint32(slot, id)
	binary.LittleEndian.PutUint32(slot[8:], 3)
	copy(slot[headerSize:], []byte{0x0a, 1, data})
}

func TestSharedSlotOwnershipAndFailureIsolation(t *testing.T) {
	var retained []byte
	service := sharedFixture(t, func(_ context.Context, arg []byte) []byte {
		switch arg[0] {
		case 1:
			panic("internal")
		case 2:
			return make([]byte, maxPayload)
		}
		retained = arg
		return arg
	})
	slot := make([]byte, slotSize)
	fillSlot(slot, 123, 42)
	service.respond(t.Context(), slot)
	if slot[4] != 0 || !bytes.Equal(slot[headerSize:headerSize+3], []byte{0x0a, 1, 42}) {
		t.Fatal("wrong response")
	}
	for _, edit := range []func(){
		func() { slot[headerSize+2] = 1 },
		func() { slot[headerSize+2] = 2 },
		func() { slot[4] = 1 },
		func() { slot[12] = 1 },
		func() { binary.LittleEndian.PutUint32(slot[8:], maxPayload+1) },
		func() { slot[headerSize+1] = 10 },
	} {
		fillSlot(slot, 123, 0)
		edit()
		service.respond(t.Context(), slot)
		if binary.LittleEndian.Uint32(slot) != 123 || binary.LittleEndian.Uint32(slot[4:]) != 1 || binary.LittleEndian.Uint32(slot[8:]) == 0 {
			t.Fatal("missing per-call error")
		}
	}
	if !bytes.Equal(retained, []byte{42}) {
		t.Fatal("retained argument changed after slot reuse")
	}
}

func TestSharedNotificationCancellationAndOutOfOrderReplies(t *testing.T) {
	service := sharedFixture(t, func(ctx context.Context, arg []byte) []byte {
		if arg[0] == 1 {
			<-ctx.Done()
		}
		return arg
	})
	region := make([]byte, 2*slotSize)
	fillSlot(region, 7, 1)
	fillSlot(region[slotSize:], 9, 2)
	parent, child := net.Pipe()
	defer func() { _ = parent.Close() }()
	if err := parent.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		var calls sync.WaitGroup
		err := service.run(child, region, &calls)
		_ = child.Close()
		calls.Wait()
		done <- err
	}()
	// Ignore a cancellation from an earlier owner of slot 0.
	if _, err := parent.Write([]byte{0, cancelBit, 6, 0, 0, 0, 1}); err != nil {
		t.Fatal(err)
	}
	expect := func(index byte) {
		t.Helper()
		var response [1]byte
		if _, err := io.ReadFull(parent, response[:]); err != nil || response[0] != index {
			t.Fatalf("slot %d: got %v, %v", index, response, err)
		}
	}
	expect(1)
	for _, fragment := range [][]byte{{cancelBit, 7}, {0, 0, 0}} {
		if _, err := parent.Write(fragment); err != nil {
			t.Fatal(err)
		}
	}
	expect(0)
	_ = parent.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestSharedMapping(t *testing.T) {
	path := filepath.Join(t.TempDir(), "session.bin")
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := mapSession(path); err == nil {
		t.Fatal("accepted truncated mapping")
	}
	if err := os.Truncate(path, regionSize); err != nil {
		t.Fatal(err)
	}
	a, closeA, err := mapSession(path)
	if err != nil {
		t.Fatal(err)
	}
	defer closeA()
	b, closeB, err := mapSession(path)
	if err != nil {
		t.Fatal(err)
	}
	defer closeB()
	a[regionSize-1] = 42
	if b[regionSize-1] != 42 {
		t.Fatal("mappings are not shared")
	}
}
