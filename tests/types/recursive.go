package batch

type Node struct {
	Value    int32
	Children []*Node
}

type Branch struct{ Child *Child }
type Child struct{ Branch *Branch }

func Tree(root Node) Node       { return root }
func Family(root Branch) Branch { return root }
