package catalog

import "strings"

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

func SearchProducts(query string) []Product {
	query = strings.ToLower(strings.TrimSpace(query))
	var matches []Product
	for _, product := range GetProducts() {
		if strings.Contains(strings.ToLower(product.Name), query) {
			matches = append(matches, product)
		}
	}
	return matches
}
