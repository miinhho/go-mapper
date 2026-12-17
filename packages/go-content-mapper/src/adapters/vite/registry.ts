import type { createDevelopmentSession } from "../../development/session.js";

type Call = ReturnType<ReturnType<typeof createDevelopmentSession>["bind"]>;

// Vite evaluates SSR modules in its own module graph. Both sides load this
// small registry through Node so a server can hand a live binding to SSR.
export const bindings = new Map<string, Call>();

export function lookup(key: string) {
  const call = bindings.get(key);
  if (!call) {
    throw new Error("Go binding expired. Reload the SSR module.");
  }
  return call;
}
