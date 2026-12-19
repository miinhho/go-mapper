import { expect, test } from "vitest";
import { waitUntil } from "../../support/go-project.js";
import { app, get } from "./support.js";

test("Next.js development reloads a changed Go function", async () => {
  const { directory, next, put, read, serve } = await app();
  await put(
    "app/api/count/route.ts",
    `import { Label } from "../../../go/api/api.go";
export async function GET() { return new Response(await Label()); }`,
  );
  await serve(directory, [next, "dev", "--hostname", "127.0.0.1"], {}, async (url) => {
    const route = url + "/api/count";
    // The first request compiles the route and its Go worker.
    const initial = await get(route, { signal: AbortSignal.timeout(60_000) });
    expect(initial.status).toBe(200);
    expect(await initial.text()).toBe("Go prerender");
    await put("go/api/api.go", (await read("go/api/api.go")).replace("Go prerender", "Go dev update"));
    await waitUntil(async () => {
      const updated = await get(route);
      return updated.ok && (await updated.text()) === "Go dev update";
    }, "updated Next.js Go binding");
  });
});
