package shipping

import "example.com/shipping/rates"

func ShippingCost(subtotal int32) int32 {
	if subtotal >= rates.FreeShipping {
		return 0
	}
	return rates.FlatRate
}
