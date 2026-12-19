import { SearchProducts } from "../../../catalog/products.go";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("query") ?? "";
  return Response.json((await SearchProducts(query)) ?? []);
}
