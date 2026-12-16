package worker

import (
	"context"
	"errors"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/miinhho/go-mapper/internal/ipc"
)

func Serve(packages ...Package) error {
	service, err := readService()
	if err != nil {
		return err
	}
	limit, err := serviceLimit(service)
	if err != nil {
		reportStartupFailure(openFailed)
		return err
	}
	d, err := compile(packages...)
	if err != nil {
		reportStartupFailure(bindingsFailed)
		return err
	}
	// The C API requires serialized ownership, not thread affinity. Only
	// this goroutine accesses the server and its loans, except for Wake.
	server, err := ipc.Open(service, limit)
	if err != nil {
		if errors.Is(err, ipc.ErrSharedMemoryFull) {
			reportStartupFailure(sharedMemoryFull)
		} else {
			reportStartupFailure(openFailed)
		}
		return err
	}
	defer server.Close()
	// The worker knows every package at startup, including late imports.
	for _, method := range d.methods {
		if !method.Streaming() {
			continue
		}
		bus, err := ipc.OpenBus(service, server)
		if err != nil {
			reportStartupFailure(openFailed)
			return err
		}
		defer bus.Close()
		d.exchange = bus.Exchange
		d.pump = bus.Pump
		break
	}

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go func() {
		waitForParent()
		stop()
		server.Wake()
	}()
	return d.run(ctx, server)
}

type completion struct {
	started, prepared, invoked, returned tracePoint
	request                              *ipc.Request
	response
}

// Only the dispatcher touches loans. It can return an abandoned request
// while user code is still running, even when the function has no context.
// Every live loan is in active, with a nil cancel for plain functions.
type calls struct {
	trace      traceLog
	dispatcher *dispatcher
	server     *ipc.Server
	active     map[*ipc.Request]context.CancelFunc
	blocked    map[*ipc.Request]completion
	done       chan completion
	running    int
	waiting    atomic.Bool
}

func (c *calls) release(req *ipc.Request) {
	delete(c.blocked, req)
	if cancel := c.active[req]; cancel != nil {
		cancel()
	}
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

func (c *calls) deliver(result completion) error {
	return c.send(result, result.request)
}

func (c *calls) send(result completion, req responder) error {
	pickedUp := traceNow()
	sent, err := result.sendFrame(req, c.dispatcher.encode)
	if errors.Is(err, ipc.ErrBackpressure) {
		if c.blocked == nil {
			c.blocked = make(map[*ipc.Request]completion)
		}
		c.blocked[result.request] = result
		return nil
	}
	delete(c.blocked, result.request)

	c.release(result.request)
	if errors.Is(err, ipc.ErrDisconnected) {
		return nil
	}
	if sent {
		c.trace.record(result, pickedUp, traceNow())
	}
	return err
}

// A wake can represent several reads or an unrelated request. Try each
// blocked request once, then return to receiving and checking cancellation.
func (c *calls) retryBlocked() error {
	for _, result := range c.blocked {
		if err := c.deliver(result); err != nil {
			return err
		}
	}
	return nil
}

func (c *calls) finish(result completion) error {
	c.running--
	if _, waiting := c.active[result.request]; !waiting {
		return nil
	}
	return c.deliver(result)
}

func (c *calls) finishReady() error {
	// Snapshot the queue so new completions cannot postpone cancellation.
	for range len(c.done) {
		if err := c.finish(<-c.done); err != nil {
			return err
		}
	}
	return nil
}

func (c *calls) publish(result completion) {
	c.done <- result
	if c.waiting.CompareAndSwap(true, false) {
		c.server.Wake()
	}
}

func (c *calls) reject(req *ipc.Request, reason string) error {
	c.active[req] = nil
	return c.deliver(completion{request: req, response: failure(reason, ipc.MaxPayload)})
}

func (c *calls) start(ctx context.Context, req *ipc.Request) error {
	if c.running == cap(c.done) {
		return c.reject(req, "Go worker busy: too many unfinished calls")
	}

	started := traceNow()
	call, err := c.dispatcher.prepare(req.Method, req.Data)
	if err != nil {
		return c.reject(req, err.Error())
	}

	prepared := traceNow()
	callCtx := ctx
	var cancel context.CancelFunc
	if call.method.Streaming() || call.method.HasContext() {
		callCtx, cancel = context.WithCancel(ctx)
	}
	c.active[req] = cancel
	c.running++
	go func() {
		// runtime.Goexit runs deferred functions but never returns to the caller.
		result := completion{request: req, started: started, prepared: prepared}
		returned := false
		defer func() {
			if !returned {
				result.response = failure("Go function exited", ipc.MaxPayload)
			}
			c.publish(result)
		}()
		result.invoked = traceNow()
		result.response = c.dispatcher.invoke(callCtx, call, ipc.MaxPayload)
		result.returned = traceNow()
		returned = true
	}()
	return nil
}

func (d *dispatcher) run(ctx context.Context, server *ipc.Server) (runErr error) {
	c := calls{
		trace:      newTraceLog(),
		dispatcher: d,
		server:     server,
		active:     make(map[*ipc.Request]context.CancelFunc, server.Limit()),
		// Timed out functions may still run. Leave one window for recovery.
		done: make(chan completion, 2*server.Limit()),
	}
	defer func() {
		for req := range c.active {
			c.release(req)
		}
		if err := c.trace.flush(); err != nil {
			runErr = errors.Join(runErr, err)
		}
	}()

	const cancellationCheck = 10 * time.Millisecond
	const idleCheck = 100 * time.Millisecond
	var nextCheck time.Time
	woke := false

	for {
		if ctx.Err() != nil {
			return nil
		}
		check := len(c.active) > 0 && time.Now().After(nextCheck)
		if check {
			if err := c.releaseAbandoned(); err != nil {
				return err
			}
			nextCheck = time.Now().Add(cancellationCheck)
		}
		// Continuous arrivals can keep the dispatcher out of the blocking
		// wait. Drain release notifications before retrying stalled replies.
		if check && !woke && len(c.blocked) != 0 {
			if err := server.Wait(0); err != nil {
				return err
			}
		}
		if woke || check {
			if d.pump != nil {
				d.pump()
			}
			woke = false
			if err := c.retryBlocked(); err != nil {
				return err
			}
		}

		if err := c.finishReady(); err != nil {
			return err
		}
		if len(c.active) < server.Limit() {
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
		woke = true
	}
}
