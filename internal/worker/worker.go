package worker

import (
	"context"
	"errors"
	"io"
	"os"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/miinhho/go-mapper/internal/ipc"
)

func Serve(packages ...Package) error {
	d, err := compile(packages...)
	if err != nil {
		return err
	}
	ready := os.Getenv("GO_MAPPER_READY")
	if ready == "" {
		return errors.New("missing worker readiness path")
	}

	// The C API requires serialized ownership, not thread affinity. Only
	// this goroutine accesses the server and its loans, except for Wake.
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
		server.Wake()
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

// Only the dispatcher goroutine touches loans. Running counts user goroutines,
// including those whose loans have already been returned to iceoryx2.
type calls struct {
	dispatcher *dispatcher
	server     *ipc.Server
	active     map[*ipc.Request]context.CancelFunc
	done       chan completion
	running    int
	waiting    atomic.Bool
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
	return result.send(result.request, c.dispatcher.encode)
}

func (c *calls) start(ctx context.Context, req *ipc.Request) error {
	if c.running == maxRunning {
		defer req.Close()
		return req.Respond(1, []byte("Go worker busy: too many unfinished calls"))
	}

	call, err := c.dispatcher.prepare(req.Method, req.Data)
	if err != nil {
		defer req.Close()
		reply := failure(err.Error(), ipc.MaxPayload)
		return reply.send(req, c.dispatcher.encode)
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
			if c.waiting.CompareAndSwap(true, false) {
				c.server.Wake()
			}
		}()
		result.response = c.dispatcher.invoke(callCtx, call, ipc.MaxPayload)
		returned = true
	}()
	return nil
}

func (d *dispatcher) run(ctx context.Context, server *ipc.Server) error {
	c := calls{
		dispatcher: d,
		server:     server,
		active:     make(map[*ipc.Request]context.CancelFunc, ipc.MaxActive),
		// Allow every user goroutine to finish even if the dispatcher shuts down.
		done: make(chan completion, maxRunning),
	}
	defer func() {
		for req := range c.active {
			c.release(req)
		}
	}()

	const cancellationCheck = 10 * time.Millisecond
	const idleCheck = 100 * time.Millisecond
	var nextCheck time.Time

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
		default:
		}
		if len(c.active) > 0 && time.Now().After(nextCheck) {
			if err := c.releaseAbandoned(); err != nil {
				return err
			}
			nextCheck = time.Now().Add(cancellationCheck)
		}

		if len(c.active) < ipc.MaxActive {
			req, err := server.Receive()
			if err != nil {
				return err
			}
			if req != nil {
				if err := c.start(ctx, req); err != nil {
					return err
				}
				continue
			}
		}

		timeout := idleCheck
		if len(c.active) > 0 {
			timeout = cancellationCheck
			// The receive queue is drained. Give a short call one turn to
			// finish in Go before paying for a native wait and wake.
			if len(c.done) == 0 {
				runtime.Gosched()
			}
		}
		// Arm before rechecking completions. A concurrent send either lands
		// in the queue before this check or posts a wake for the native wait.
		c.waiting.Store(true)
		if len(c.done) != 0 {
			c.waiting.Store(false)
			continue
		}
		err := server.Wait(timeout)
		c.waiting.Store(false)
		if err != nil {
			return err
		}
	}
}
