import type { RuntimeRevision } from "../compiler/analyze.js";
import { createDevelopmentSession } from "../development/session.js";
import { projectSettings } from "../project/settings.js";

// The API routes and the Vite SSR app import this same external module in
// Nitro's worker. Its lifetime ends when Nitro replaces that worker.
let session: ReturnType<typeof createDevelopmentSession> | undefined;

export function bind({ root, ...revision }: RuntimeRevision & { root: string }) {
  session ??= createDevelopmentSession({ defaults: () => projectSettings(root).worker });
  return session.bind(revision);
}

export default function setup(app: { hooks: { hook(name: "close", close: () => Promise<void>): void } }) {
  app.hooks.hook("close", async () => {
    await session?.close();
  });
}
