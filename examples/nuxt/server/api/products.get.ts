import { SearchProducts } from "../../catalog/products.go";

export default defineEventHandler(async (event) => {
  const { q } = getQuery(event);
  return (await SearchProducts(typeof q === "string" ? q : "")) ?? [];
});
