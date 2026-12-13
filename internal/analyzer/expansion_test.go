package analyzer

import (
	"fmt"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"pgregory.net/rapid"
)

// Construct a DAG directly so Go doesn't have to compile a multi-terabyte value.
func sharedBinaryTree(levels int) types.Type {
	var typ types.Type = types.Typ[types.Int32]
	for i := 1; i <= levels; i++ {
		fields := []*types.Var{
			types.NewField(token.NoPos, nil, "Left", typ, false),
			types.NewField(token.NoPos, nil, "Right", typ, false),
		}
		name := types.NewTypeName(token.NoPos, nil, fmt.Sprintf("T%d", i), nil)
		typ = types.NewNamed(name, types.NewStruct(fields, nil), nil)
	}
	return typ
}

func TestExpandedValueLimit(t *testing.T) {
	if _, err := valueType(sharedBinaryTree(40), nil, make(map[types.Type]bool)); err == nil || !strings.Contains(err.Error(), "expanded values") {
		t.Fatalf("expected expansion diagnostic, got %v", err)
	}
}

func TestSharedSubtreeBudgets(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		levels := rapid.IntRange(0, 12).Draw(t, "branches")
		tree := sharedBinaryTree(levels)
		// The expanded tree has one fewer node than twice its leaf count.
		nodes := 2*(1<<levels) - 1
		room := min(maxTypeDepth-(levels+1), maxExpandedValues-nodes)
		chain := []types.Type{tree}
		for range room + 1 {
			chain = append(chain, types.NewSlice(chain[len(chain)-1]))
		}
		warm := rapid.IntRange(0, room).Draw(t, "cached prefix")
		pkg := &Package{cache: make(map[types.Type]mappedType)}
		for _, index := range []int{warm, room + 1, room} {
			got, err := pkg.newWalk().subtree(chain[index], nil)
			if index > room {
				if err == nil {
					t.Fatalf("accepted %d nodes at depth %d", nodes+index, levels+1+index)
				}
				continue
			}
			if err != nil || got.size != nodes+index || got.depth != levels+1+index {
				t.Fatalf("wrappers=%d size=%d depth=%d error=%v", index, got.size, got.depth, err)
			}
		}
	})
}

func TestRecursiveCollectionGraphs(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		length := rapid.IntRange(1, maxTypeDepth).Draw(t, "chain length")
		back := rapid.IntRange(0, length-1).Draw(t, "back edge")
		nodes := make([]*types.Named, length)
		for i := range nodes {
			name := types.NewTypeName(token.NoPos, nil, fmt.Sprintf("N%d", i), nil)
			nodes[i] = types.NewNamed(name, nil, nil)
		}
		for i := 0; i < length-1; i++ {
			nodes[i].SetUnderlying(types.NewSlice(nodes[i+1]))
		}
		nodes[length-1].SetUnderlying(types.NewSlice(nodes[back]))
		if _, err := valueType(nodes[0], nil, make(map[types.Type]bool)); err == nil || !strings.Contains(err.Error(), "recursive Go type") {
			t.Fatalf("expected recursion through N%d, got %v", back, err)
		}
	})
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
