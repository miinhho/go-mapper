package catalog

type Product struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Cents int32  `json:"cents"`
}

func GetProducts() []Product {
	return []Product{
		{ID: "espresso", Name: "Espresso", Cents: 300},
		{ID: "latte", Name: "Café Latte", Cents: 450},
		{ID: "matcha", Name: "Matcha Latte", Cents: 500},
	}
}

func GetProduct(id string) *Product {
	for _, product := range GetProducts() {
		if product.ID == id {
			return &product
		}
	}
	return nil
}
