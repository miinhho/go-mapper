import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { GetProducts, SearchProducts } from "./products.go";

export const getProducts = createServerFn({ method: "GET" }).handler(() => GetProducts());

export const searchProducts = createServerFn({ method: "GET" })
  .validator(z.string())
  .handler(({ data }) => SearchProducts(data));
