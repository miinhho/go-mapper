package batch

type UserID int64
type ID = UserID
type ProductID int64
type LabelID string
type TagID string
type Enabled bool
type Visible bool

type Order struct {
	User     ID
	Products []ProductID
}

func User(id ID) UserID              { return id }
func Product(id ProductID) ProductID { return id }
func Store(order Order) Order        { return order }
func LabelFor(id LabelID) LabelID    { return id }
func Status(on Enabled) Enabled      { return on }
