import type { RuntimeRevision } from "../../compiler/analyze.js";
import { createDevelopmentSession } from "../../development/session.js";
import type { WorkerDefaults } from "../../settings.js";

const sessions = new Map<string, ReturnType<typeof createDevelopmentSession>>();

export function binding(id: string, defaults: WorkerDefaults) {
  return (revision: RuntimeRevision) => {
    let session = sessions.get(id);
    if (!session) {
      session = createDevelopmentSession({ defaults: () => defaults });
      sessions.set(id, session);
    }
    return session.bind(revision);
  };
}

export async function closeSession(id: string) {
  const session = sessions.get(id);
  sessions.delete(id);
  await session?.close();
}

/** Release development workers in a server process that runs separately from the compiler. */
export async function closeWorkers() {
  await Promise.all(Array.from(sessions.keys(), closeSession));
}

process.on("beforeExit", () => {
  closeWorkers().catch((error) => process.emitWarning(error));
});
