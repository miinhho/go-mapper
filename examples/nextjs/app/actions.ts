"use server";

import { SearchProducts } from "../catalog/products.go";

export async function searchProducts(_previous: unknown, form: FormData) {
  return (await SearchProducts(String(form.get("query") ?? ""))) ?? [];
}
