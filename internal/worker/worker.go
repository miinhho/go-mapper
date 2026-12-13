package worker

import (
	"context"
	"errors"
	"io"
	"os"
	"runtime"
	"time"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/ipc"
)

func Serve(functions []binding.Function, schema string) error {
	d, err := compile(functions, schema)
	if err != nil {
		return err
	}
	ready := os.Getenv("GO_MAPPER_READY")
	if ready == "" {
		return errors.New("missing worker readiness path")
	}

	// Keep all native handles on one thread. Only fully decoded Go values
	// cross into user goroutines.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	server, err := ipc.Open(os.Getenv("GO_MAPPER_SHM_NAME"))
	if err != nil {
		return err
	}
	defer server.Close()

	if err := os.WriteFile(ready, nil, 0600); err != nil {
		return err
	}

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go func() {
		// The pipe signals parent lifetime. User functions keep stdout and stderr.
		_, _ = io.Copy(io.Discard, os.Stdin)
		stop()
	}()
	return d.run(ctx, server)
}

type completion struct {
	request *ipc.Request
	response
}

// A full window of abandoned functions may keep running after their caller
// times out. Reserve a second window for recovery calls, then reject overload.
const maxRunning = 2 * ipc.MaxActive

// Only the dispatcher thread touches loans. Running counts user goroutines,
// including those whose loans have already been returned to iceoryx2.
type calls struct {
	active  map[*ipc.Request]context.CancelFunc
	done    chan completion
	running int
}

func (c *calls) release(req *ipc.Request) {
	c.active[req]()
	delete(c.active, req)
	req.Close()
}

func (c *calls) releaseAbandoned() error {
	for req := range c.active {
		connected, err := req.Connected()
		if err != nil {
			return err
		}
		if !connected {
			c.release(req)
		}
	}
	return nil
}

func (c *calls) finish(result completion) error {
	c.running--
	if _, waiting := c.active[result.request]; !waiting {
		return nil
	}
	defer c.release(result.request)
	return result.request.Respond(result.code, result.data)
}

func (c *calls) start(ctx context.Context, d *dispatcher, req *ipc.Request) error {
	if c.running == maxRunning {
		defer req.Close()
		return req.Respond(1, []byte("Go worker busy: too many unfinished calls"))
	}

	call, err := d.prepare(req.Method, req.Data)
	if err != nil {
		defer req.Close()
		reply := failure(err.Error(), ipc.MaxPayload)
		return req.Respond(reply.code, reply.data)
	}

	callCtx, cancel := context.WithCancel(ctx)
	c.active[req] = cancel
	c.running++
	go func() {
		// runtime.Goexit runs deferred functions but never returns to the caller.
		result := completion{request: req}
		returned := false
		defer func() {
			if !returned {
				result.response = failure("Go function exited", ipc.MaxPayload)
			}
			c.done <- result
		}()
		result.response = d.invoke(callCtx, call, ipc.MaxPayload)
		returned = true
	}()
	return nil
}

func (d *dispatcher) run(ctx context.Context, server *ipc.Server) error {
	c := calls{
		active: make(map[*ipc.Request]context.CancelFunc, ipc.MaxActive),
		// Allow every user goroutine to finish even if the dispatcher shuts down.
		done: make(chan completion, maxRunning),
	}
	defer func() {
		for req := range c.active {
			c.release(req)
		}
	}()

	timer := time.NewTimer(0)
	defer timer.Stop()
	var nextCheck time.Time
	var delay time.Duration

	for {
		if ctx.Err() != nil {
			return nil
		}
		// Drain completions even under a steady stream of rejected requests.
		select {
		case result := <-c.done:
			if err := c.finish(result); err != nil {
				return err
			}
			delay = 0
		default:
		}
		if len(c.active) > 0 && time.Now().After(nextCheck) {
			if err := c.releaseAbandoned(); err != nil {
				return err
			}
			nextCheck = time.Now().Add(10 * time.Millisecond)
		}

		if len(c.active) < ipc.MaxActive {
			req, err := server.Receive()
			if err != nil {
				return err
			}
			if req != nil {
				delay = 0
				if err := c.start(ctx, d, req); err != nil {
					return err
				}
				continue
			}
		}

		// Nonblocking receive has no wait handle. Back off when idle, but
		// wake immediately for finished calls or parent shutdown.
		timer.Reset(delay)
		select {
		case <-ctx.Done():
			return nil
		case result := <-c.done:
			if err := c.finish(result); err != nil {
				return err
			}
			delay = 0
		case <-timer.C:
			delay = min(2*time.Millisecond, 2*delay+10*time.Microsecond)
		}
	}
}
