import { SearchProducts } from "../lib/server/products.go";
import type { PageServerLoadEvent } from "./$types";

export async function load({ url }: PageServerLoadEvent) {
  const query = url.searchParams.get("q") ?? "";
  const matches = await SearchProducts(query);

  return { query, products: matches ?? [] };
}
