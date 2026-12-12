import Fastify from "fastify";
import { Analyze } from "./csv/parser.go";

const app = Fastify({ bodyLimit: 64 * 1024 });

app.addContentTypeParser("text/csv", { parseAs: "string" }, (_request, body, done) => done(null, body));

app.post<{ Body: string }>("/analyze", async (request, reply) => {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "text/csv") {
    return reply.code(415).send({ error: "Expected text/csv" });
  }
  try {
    return await Analyze(request.body);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("invalid CSV:")) {
      return reply.code(400).send({ error: error.message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: "CSV analysis failed" });
  }
});

const address = await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT ?? 3000) });
console.log(address);
