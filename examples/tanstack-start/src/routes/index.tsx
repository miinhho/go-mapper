import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { z } from "zod";
import { GetProducts, SearchProducts } from "../products.go";

const list = createServerFn({ method: "GET" }).handler(() => GetProducts());
const search = createServerFn({ method: "GET" })
  .validator(z.string())
  .handler(({ data }) => SearchProducts(data));

export const Route = createFileRoute("/")({
  loader: () => list(),
  component: Menu,
});

function Menu() {
  const menu = Route.useLoaderData();
  const [query, setQuery] = useState("");
  const runSearch = useServerFn(search);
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
