import { createServer } from "node:http";
import { ShippingCost } from "./shipping.go";

const server = createServer(async (request, response) => {
  const searchParams = new URLSearchParams(request.url?.split("?")[1]);
  const subtotal = Number(searchParams.get("subtotal") ?? 35);
  if (!Number.isInteger(subtotal) || subtotal < 0 || subtotal > 2_147_483_647) {
    response.writeHead(400).end("Enter a whole number of dollars between 0 and 2147483647.");
    return;
  }

  try {
    const shipping = await ShippingCost(subtotal);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ subtotal, shipping, total: subtotal + shipping }));
  } catch (error) {
    console.error(error);
    response.writeHead(500).end("Shipping quote unavailable");
  }
});

server.listen(3000, () => console.log("Open http://localhost:3000/?subtotal=35"));

process.on("SIGINT", () => server.close());
process.on("SIGTERM", () => server.close());
