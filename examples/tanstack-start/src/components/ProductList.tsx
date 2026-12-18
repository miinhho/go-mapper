import type { Product } from "../products.go";

interface ProductListProps {
  products: Product[];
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
