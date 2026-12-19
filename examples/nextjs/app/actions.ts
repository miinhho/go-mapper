"use server";

import { SearchProducts } from "../catalog/products.go";

export async function searchProducts(_previous: unknown, form: FormData) {
  const query = String(form.get("query") ?? "");
  const products = await SearchProducts(query);

  return products ?? [];
}
