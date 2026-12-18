import { useFetcher } from "react-router";
import { GetProducts, SearchProducts } from "../products.go";
import { ProductList } from "../components/ProductList";
import type { Route } from "./+types/menu";

export function loader() {
  return GetProducts();
}

export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData();
  const query = form.get("q");

  if (typeof query !== "string") {
    return GetProducts();
  }

  const matches = await SearchProducts(query);
  return matches ?? [];
}

export default function Menu({ loaderData, actionData }: Route.ComponentProps) {
  const search = useFetcher<typeof action>();
  const products = search.data ?? actionData ?? loaderData ?? [];

  return (
    <main>
      <title>Coffee menu</title>
      <h1>Coffee menu</h1>
      <search.Form method="post" role="search">
        <input type="search" name="q" aria-label="Drink name" />
        <button>Search</button>
      </search.Form>
      <ProductList products={products} />
    </main>
  );
}
