import type { Product } from "../products.go";

interface ProductListProps {
  // Product types cents as number. FromGo<Product> preserves the int32 brand.
  products: Product[];
}

export function ProductList({ products }: ProductListProps) {
  if (products.length === 0) {
    return <p>No drinks found.</p>;
  }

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
