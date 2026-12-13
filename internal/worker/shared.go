package worker

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"

	"connectrpc.com/connect/v2/connectproto"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

const (
	maxActive   = 16
	cancelEvent = 0x80
)

type message struct {
	id, code uint32
	data     []byte
}

type messageQueue interface {
	receive() (message, error)
	send(message) error
	close()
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

func serveShared(name string, functions []binding.Function, schema string) error {
	service, err := compileShared(functions, schema)
	if err != nil {
		return err
	}
	token := os.Getenv("GO_MAPPER_TOKEN")
	if len(token) != 48 {
		return errors.New("invalid worker session")
	}
	queue, err := openQueue(os.Getenv("GO_MAPPER_SHM_LIB"), name)
	if err != nil {
		return err
	}
	defer queue.close()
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
	return service.run(pipe, queue)
}

// Only the dispatcher receives. Each concurrent call owns its request bytes.
// Serialize sends and notifications, then detach the queue before unloading
// the library, even if a user function ignores context cancellation.
func (s *sharedService) run(pipe io.ReadWriteCloser, queue messageQueue) error {
	var mu sync.Mutex
	active := make(map[uint32]context.CancelFunc, maxActive)
	defer func() {
		mu.Lock()
		defer mu.Unlock()
		for _, cancel := range active {
			cancel()
		}
		active = nil
	}()
	reader := bufio.NewReader(pipe)
	for {
		event, err := reader.ReadByte()
		if errors.Is(err, io.EOF) || errors.Is(err, os.ErrClosed) {
			return nil
		}
		if err != nil {
			return err
		}
		switch event {
		case cancelEvent:
			var id uint32
			if err := binary.Read(reader, binary.LittleEndian, &id); err != nil {
				return err
			}
			mu.Lock()
			cancel := active[id]
			mu.Unlock()
			if cancel != nil {
				cancel()
			}
			continue
		case 0:
		default:
			return errors.New("invalid shared worker notification")
		}

		input, err := queue.receive()
		if err != nil {
			return err
		}
		mu.Lock()
		if input.id == 0 || active[input.id] != nil || len(active) >= maxActive {
			mu.Unlock()
			return errors.New("invalid or excess shared worker call")
		}
		ctx, cancel := context.WithCancel(context.Background())
		active[input.id] = cancel
		mu.Unlock()
		go func() {
			defer cancel()
			response := s.respond(ctx, input)
			mu.Lock()
			defer mu.Unlock()
			if active == nil {
				return
			}
			delete(active, input.id)
			err := queue.send(response)
			if err == nil {
				_, err = pipe.Write([]byte{0})
			}
			if err != nil {
				_ = pipe.Close()
			}
		}()
	}
}

func (s *sharedService) respond(ctx context.Context, input message) (response message) {
	defer func() {
		if recover() != nil {
			response = message{input.id, 1, []byte("Go function panicked")}
		}
	}()
	data, err := s.invoke(ctx, input)
	if err != nil {
		reason := err.Error()
		if len(reason) > maxPayload {
			reason = "Go worker error exceeds 1 MiB"
		}
		return message{input.id, 1, []byte(reason)}
	}
	return message{input.id, 0, data}
}

func (s *sharedService) invoke(ctx context.Context, request message) ([]byte, error) {
	if uint64(request.code) >= uint64(len(s.methods)) || len(request.data) > maxPayload {
		return nil, errors.New("invalid shared request")
	}
	method := s.methods[request.code]
	input := method.NewRequest()
	if err := s.codec.UnmarshalOptions.Unmarshal(request.data, input); err != nil {
		return nil, err
	}
	output, err := method.Invoke(ctx, input)
	if err != nil {
		return nil, err
	}
	options := s.codec.MarshalOptions
	if options.Size(output) > maxPayload {
		return nil, errors.New("response exceeds 1 MiB")
	}
	options.UseCachedSize = true
	return options.Marshal(output)
}
