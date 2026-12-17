package codec

import (
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

// The schema uses proto2 optional fields for records and nullable entries.
// Encoding knows all their values in descriptor order. Keep those slots until
// a caller requests a mutation, then delegate to a regular dynamic message.
// Repeated fields and the outer request/response stay dynamic throughout.
type record struct {
	protoreflect.Message
	slots []protoreflect.Value
}

func recordEncoder(desc protoreflect.MessageDescriptor) func([]protoreflect.Value) protoreflect.Value {
	empty := dynamicpb.NewMessageType(desc).Zero()
	return func(slots []protoreflect.Value) protoreflect.Value {
		return protoreflect.ValueOfMessage(&record{Message: empty, slots: slots})
	}
}

func (r *record) IsValid() bool                        { return true }
func (r *record) ProtoReflect() protoreflect.Message   { return r }
func (r *record) Interface() protoreflect.ProtoMessage { return r }

func (r *record) Range(visit func(protoreflect.FieldDescriptor, protoreflect.Value) bool) {
	if r.slots == nil {
		r.Message.Range(visit)
		return
	}
	fields := r.Descriptor().Fields()
	for i, value := range r.slots {
		if value.IsValid() && !visit(fields.Get(i), value) {
			return
		}
	}
}

func (r *record) Has(fd protoreflect.FieldDescriptor) bool {
	if r.slots != nil && fd.ContainingMessage() == r.Descriptor() && !fd.IsExtension() {
		return r.slots[fd.Index()].IsValid()
	}
	return r.Message.Has(fd)
}

func (r *record) Get(fd protoreflect.FieldDescriptor) protoreflect.Value {
	if r.slots != nil && r.Has(fd) {
		return r.slots[fd.Index()]
	}
	return r.Message.Get(fd)
}

func (r *record) writable() protoreflect.Message {
	if r.slots != nil {
		msg := r.New()
		r.Range(func(fd protoreflect.FieldDescriptor, value protoreflect.Value) bool {
			msg.Set(fd, value)
			return true
		})
		r.Message, r.slots = msg, nil
	}
	return r.Message
}

func (r *record) Set(fd protoreflect.FieldDescriptor, value protoreflect.Value) {
	r.writable().Set(fd, value)
}

func (r *record) Clear(fd protoreflect.FieldDescriptor) {
	r.writable().Clear(fd)
}

func (r *record) Mutable(fd protoreflect.FieldDescriptor) protoreflect.Value {
	return r.writable().Mutable(fd)
}

func (r *record) SetUnknown(raw protoreflect.RawFields) {
	r.writable().SetUnknown(raw)
}
