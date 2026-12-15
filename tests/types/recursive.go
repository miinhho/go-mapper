package batch

type Node struct {
	Value    int32
	Children []*Node
}

type Branch struct {
	Value int32
	Child *Child
}
type Forest []Branch

func Tree(root Node) Node       { return root }
func Family(root Branch) Branch { return root }

type privateTree struct {
	Value    int32
	Children []*privateTree
}

type Grove struct{ Root privateTree }

func Hidden(root privateTree) privateTree { return root }
func Visit(g Grove) Grove                 { return g }
