import { setTimeout as delay } from "node:timers/promises";

export async function waitUntil(
  check: () => boolean | Promise<boolean>,
  description: string,
  timeout = 40_000,
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${description}`);
}
