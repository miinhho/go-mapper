import type { RuntimeRevision } from "../../compiler/analyze.js";
import { createDevelopmentSession } from "../../development/session.js";
import { projectSettings } from "../../project/settings.js";

const sessions = new Map<string, ReturnType<typeof createDevelopmentSession>>();

export function sessionFor(id: string, root: string) {
  let session = sessions.get(id);
  if (!session) {
    session = createDevelopmentSession({ defaults: () => projectSettings(root).worker });
    sessions.set(id, session);
  }
  return session;
}

export function binding(id: string, root: string) {
  return (revision: RuntimeRevision) => sessionFor(id, root).bind(revision);
}

export async function closeSession(id: string) {
  const session = sessions.get(id);
  sessions.delete(id);
  await session?.close();
}

// A development server can run independently of the compiler. Keep bindings
// usable if another beforeExit listener schedules more work.
process.on("beforeExit", () => {
  for (const session of sessions.values()) {
    session.resetIfIdle()?.catch((error) => process.emitWarning(error));
  }
});
