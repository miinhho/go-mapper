package analyzer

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

func TestCachedTypeNestingLimit(t *testing.T) {
	chain := make([]types.Type, 241)
	chain[0] = types.NewNamed(types.NewTypeName(token.NoPos, nil, "T0", nil), types.Typ[types.Int32], nil)
	for i := 1; i < len(chain); i++ {
		child := types.NewField(token.NoPos, nil, "Child", chain[i-1], false)
		name := types.NewTypeName(token.NoPos, nil, fmt.Sprintf("T%d", i), nil)
		chain[i] = types.NewNamed(name, types.NewStruct([]*types.Var{child}, nil), nil)
	}
	for _, index := range []int{127, 128, 240} {
		// analyzeFunction visits the T120 result before the parameter.
		walk := typeWalk{seen: make(map[types.Type]bool), cache: make(map[types.Type]mappedType)}
		if _, err := walk.visit(chain[120], nil); err != nil {
			t.Fatal(err)
		}
		_, err := walk.visit(chain[index], nil)
		if index == 127 {
			if err != nil {
				t.Errorf("T127 should fit exactly: %v", err)
			}
		} else if err == nil || !strings.Contains(err.Error(), "128 levels of nesting") {
			t.Errorf("T%d should exceed the depth limit, got %v", index, err)
		}
	}
}
