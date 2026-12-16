package worker

import (
	"context"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/ipc"
)

type blockedReply struct {
	testRequest
	status error
}

func (r *blockedReply) Respond(code uint32, data []byte) error {
	if r.status != nil {
		return r.status
	}
	return r.testRequest.Respond(code, data)
}

func TestRetryTerminalRejection(t *testing.T) {
	req := new(ipc.Request)
	c := calls{dispatcher: &dispatcher{}, active: map[*ipc.Request]context.CancelFunc{req: nil}}
	frame := completion{request: req, response: failure("busy", ipc.MaxPayload)}
	out := &blockedReply{status: ipc.ErrBackpressure}
	if err := c.send(frame, out); err != nil || len(c.blocked) != 1 || len(c.active) != 1 {
		t.Fatalf("did not retain pending rejection: %v", err)
	}
	out.status = nil
	if err := c.send(c.blocked[req], out); err != nil || out.reason != "busy" || len(c.blocked) != 0 || len(c.active) != 0 {
		t.Fatalf("did not deliver pending rejection: %v", err)
	}
}
