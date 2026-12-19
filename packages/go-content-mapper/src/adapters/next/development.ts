import { createDevelopmentSession } from "../../development/session.js";
import { projectSettings } from "../../project/settings.js";

// Next starts the server through its own package entry point. Read settings from the app.
const session = createDevelopmentSession({ defaults: () => projectSettings(process.cwd()).worker });
export const { bind } = session;

process.on("beforeExit", () => {
  session.reset().catch((error) => process.emitWarning(error));
});
