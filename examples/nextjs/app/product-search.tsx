"use client";

import { useActionState } from "react";
import type { Product } from "../catalog/products.go";
import { searchProducts } from "./actions";

export function ProductSearch({ initialProducts }: { initialProducts: Product[] }) {
  const [products, action] = useActionState(searchProducts, initialProducts);
  return (
    <main>
      <h1>Product catalog</h1>
      <form action={action}>
        <label>
          Product name <input name="query" />
        </label>
        <button>Search</button>
      </form>
      {products.length ? (
        <ul>
          {products.map((product) => (
            <li key={product.id}>{product.name}</li>
          ))}
        </ul>
      ) : (
        <p>No products found.</p>
      )}
    </main>
  );
}
