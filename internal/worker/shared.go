package worker

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"

	"connectrpc.com/connect/v2/connectproto"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

const (
	slots      = 16
	headerSize = 16
	slotSize   = headerSize + maxPayload
	regionSize = slots * slotSize
	cancelBit  = 0x80
)

func checkSize(file *os.File) error {
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() != regionSize {
		return errors.New("invalid shared memory region")
	}
	return nil
}

type sharedService struct {
	methods []*binding.Binding
	codec   *connectproto.BinaryCodec
}

func compileShared(functions []binding.Function, schema string) (*sharedService, error) {
	service, err := protobuf.Service(schema)
	if err != nil {
		return nil, err
	}
	if service.Methods().Len() != len(functions) {
		return nil, errors.New("inconsistent worker service")
	}
	s := &sharedService{codec: binaryCodec(protobuf.OptionalOnly(service.ParentFile()))}
	for i, fn := range functions {
		method, err := fn.Compile(service.Methods().Get(i))
		if err != nil {
			return nil, fmt.Errorf("%s: %w", fn.Name, err)
		}
		s.methods = append(s.methods, method)
	}
	return s, nil
}

func serveShared(dir string, functions []binding.Function, schema string) error {
	service, err := compileShared(functions, schema)
	if err != nil {
		return err
	}
	token := os.Getenv("GO_MAPPER_TOKEN")
	if len(token) != 48 {
		return errors.New("invalid worker session")
	}
	region, release, err := mapSession(filepath.Join(dir, "session.bin"))
	if err != nil {
		return err
	}
	var calls sync.WaitGroup
	// Parent exit must not be held up by user functions ignoring their contexts.
	// Keep the view mapped until their last access or process exit.
	defer func() {
		go func() {
			calls.Wait()
			release()
		}()
	}()
	pipe, err := dialNotifications(os.Getenv("GO_MAPPER_SHM_NOTIFY"))
	if err != nil {
		return err
	}
	defer func() { _ = pipe.Close() }()
	if _, err := io.WriteString(pipe, token); err != nil {
		return err
	}
	if err := publishReady("shm"); err != nil {
		return err
	}

	go func() {
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = pipe.Close()
	}()
	return service.run(pipe, region, &calls)
}

type activeCall struct {
	id     uint32
	cancel context.CancelFunc
}

// Ownership of one slot moves with its notification. Cancellation signals the
// context, but the sender still waits for the response before reusing the slot.
func (s *sharedService) run(pipe io.ReadWriteCloser, region []byte, calls *sync.WaitGroup) error {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	var mu sync.Mutex
	var active [slots]activeCall
	reader := bufio.NewReader(pipe)
	for {
		event, err := reader.ReadByte()
		if errors.Is(err, io.EOF) || errors.Is(err, os.ErrClosed) {
			return nil
		}
		if err != nil {
			return err
		}
		index := event &^ cancelBit
		if index >= slots {
			return errors.New("invalid shared slot index")
		}
		if event&cancelBit != 0 {
			var id uint32
			if err := binary.Read(reader, binary.LittleEndian, &id); err != nil {
				return err
			}
			mu.Lock()
			call := active[index]
			mu.Unlock()
			if call.cancel != nil && call.id == id {
				call.cancel()
			}
			continue
		}

		start := int(index) * slotSize
		slot := region[start : start+slotSize : start+slotSize]
		mu.Lock()
		if active[index].cancel != nil {
			mu.Unlock()
			return errors.New("shared slot already active")
		}
		request, cancel := context.WithCancel(ctx)
		active[index] = activeCall{binary.LittleEndian.Uint32(slot), cancel}
		mu.Unlock()
		calls.Go(func() {
			defer cancel()
			s.respond(request, slot)
			mu.Lock()
			active[index] = activeCall{}
			_, err := pipe.Write([]byte{index})
			mu.Unlock()
			if err != nil {
				_ = pipe.Close()
			}
		})
	}
}

func (s *sharedService) respond(ctx context.Context, slot []byte) {
	defer func() {
		if recover() != nil {
			writeFailure(slot, "Go function panicked")
		}
	}()
	n, err := s.invoke(ctx, slot)
	if err != nil {
		writeFailure(slot, err.Error())
		return
	}
	binary.LittleEndian.PutUint32(slot[4:], 0)
	binary.LittleEndian.PutUint32(slot[8:], uint32(n))
}

func writeFailure(slot []byte, reason string) {
	if len(reason) > maxPayload {
		reason = "Go worker error exceeds shared slot capacity"
	}
	n := copy(slot[headerSize:], reason)
	binary.LittleEndian.PutUint32(slot[4:], 1)
	binary.LittleEndian.PutUint32(slot[8:], uint32(n))
	binary.LittleEndian.PutUint32(slot[12:], 0)
}

func (s *sharedService) invoke(ctx context.Context, slot []byte) (int, error) {
	index := binary.LittleEndian.Uint32(slot[4:])
	size := binary.LittleEndian.Uint32(slot[8:])
	if uint64(index) >= uint64(len(s.methods)) || size > maxPayload || binary.LittleEndian.Uint32(slot[12:]) != 0 {
		return 0, errors.New("invalid shared request header")
	}
	payload := slot[headerSize:]
	method := s.methods[index]
	input := method.NewRequest()
	// The protobuf decoder owns its byte fields. Go targets can safely retain
	// arguments even after the response overwrites this same slot.
	if err := s.codec.UnmarshalOptions.Unmarshal(payload[:size], input); err != nil {
		return 0, err
	}
	output, err := method.Invoke(ctx, input)
	if err != nil {
		return 0, err
	}
	options := s.codec.MarshalOptions
	if options.Size(output) > maxPayload {
		return 0, errors.New("response exceeds shared slot capacity")
	}
	options.UseCachedSize = true
	result, err := options.MarshalAppend(payload[:0], output)
	return len(result), err
}
