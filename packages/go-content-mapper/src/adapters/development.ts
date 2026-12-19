import { createDevelopmentSession } from "../development/session.js";
import { projectSettings } from "../project/settings.js";

// Framework CLIs start the server through their own package entry points.
const session = createDevelopmentSession({ defaults: () => projectSettings(process.cwd()).worker });
export const { bind } = session;

process.on("beforeExit", () => {
  session.reset().catch((error) => process.emitWarning(error));
});
