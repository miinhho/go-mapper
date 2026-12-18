import Fastify from "fastify";
import { GetProduct, GetProducts } from "./products.go";

const app = Fastify();

app.get("/products", () => GetProducts());

app.get<{ Params: { id: string } }>("/products/:id", async (request, reply) => {
  const product = await GetProduct(request.params.id);
  if (product === null) {
    return reply.code(404).send({ error: "Product not found" });
  }
  return product;
});

const address = await app.listen({ port: 3000 });
console.log(`Browse the catalog at ${address}/products`);
