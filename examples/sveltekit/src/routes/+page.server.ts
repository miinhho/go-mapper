import { SearchProducts } from "../lib/server/products.go";
import type { PageServerLoad } from "./$types";

export const load = (async ({ url }) => {
  const query = url.searchParams.get("q") ?? "";
  return { query, products: (await SearchProducts(query)) ?? [] };
}) satisfies PageServerLoad;
