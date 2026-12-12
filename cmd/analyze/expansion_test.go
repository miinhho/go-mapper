package main

import (
	"fmt"
	"go/token"
	"go/types"
	"strings"
	"testing"
)

func TestExpandedValueLimit(t *testing.T) {
	// Construct the graph directly so Go doesn't have to compile a multi-terabyte value.
	var typ types.Type = types.Typ[types.Int32]
	for i := 1; i <= 40; i++ {
		fields := []*types.Var{
			types.NewField(token.NoPos, nil, "Left", typ, false),
			types.NewField(token.NoPos, nil, "Right", typ, false),
		}
		name := types.NewTypeName(token.NoPos, nil, fmt.Sprintf("T%d", i), nil)
		typ = types.NewNamed(name, types.NewStruct(fields, nil), nil)
	}
	if _, err := valueType(typ, nil, make(map[types.Type]bool)); err == nil || !strings.Contains(err.Error(), "expanded values") {
		t.Fatalf("expected expansion diagnostic, got %v", err)
	}
}
