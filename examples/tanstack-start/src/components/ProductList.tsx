import type { FromGo } from "go-content-mapper/types";
import type { Product } from "../products.go";

interface ProductListProps {
  products: FromGo<Product>[];
}

export function ProductList({ products }: ProductListProps) {
  return (
    <ul>
      {products.map((product) => (
        <li key={product.id}>
          <span>{product.name}</span>
          <span>${(product.cents / 100).toFixed(2)}</span>
        </li>
      ))}
    </ul>
  );
}
