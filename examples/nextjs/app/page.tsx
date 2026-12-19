import { GetProducts } from "../catalog/products.go";
import { ProductSearch } from "./product-search";

export const dynamic = "force-dynamic";

export default async function Page() {
  return <ProductSearch initialProducts={(await GetProducts()) ?? []} />;
}
