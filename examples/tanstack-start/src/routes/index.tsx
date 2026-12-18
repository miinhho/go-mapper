import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { getProducts, searchProducts } from "../products.functions";

export const Route = createFileRoute("/")({
  loader: () => getProducts(),
  component: Menu,
});

function Menu() {
  const menu = Route.useLoaderData();
  const [query, setQuery] = useState("");
  const runSearch = useServerFn(searchProducts);
  const results = useQuery({
    queryKey: ["products", query],
    queryFn: () => runSearch({ data: query }),
    enabled: query !== "",
  });
  const products = query ? results.data : menu;

  return (
    <main>
      <h1>Café menu</h1>
      <input
        type="search"
        aria-label="Search drinks"
        placeholder="Search drinks"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {results.isLoading && <p role="status">Searching…</p>}
      {query && results.isError && <p role="alert">Could not load drinks.</p>}
      {results.isSuccess && products === null && <p role="status">No matching drinks.</p>}
      <ul>
        {products?.map((product) => (
          <li key={product.id}>
            <span>{product.name}</span>
            <span>${(product.cents / 100).toFixed(2)}</span>
          </li>
        ))}
      </ul>
    </main>
  );
}
