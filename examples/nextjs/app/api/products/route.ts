import { SearchProducts } from "../../../catalog/products.go";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = url.searchParams.get("query") ?? "";
  const products = await SearchProducts(query);

  return Response.json(products ?? []);
}
