import { SearchProducts } from "../../catalog/products.go";

export default defineEventHandler(async (event) => {
  const { q } = getQuery(event);
  const query = typeof q === "string" ? q : "";
  const matches = await SearchProducts(query);
  return matches ?? [];
});
