import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createDevelopmentSession } from "../../development/session.js";
import { projectSettings } from "../../project/settings.js";
import type { RuntimeMetadata } from "../../contract.js";
import { checkConstants } from "./constants.js";

const session = createDevelopmentSession({
  defaults: () => projectSettings(process.argv[1] ? dirname(resolve(process.argv[1])) : process.cwd()).worker,
  checkConstants,
});
export const { reset: closeWorkers, watcher } = session;

process.on("beforeExit", () => {
  closeWorkers().catch((error) => process.emitWarning(error));
});

export function bind({ path, stamp, module }: { path: string; stamp: string; module: RuntimeMetadata }) {
  return session.bind({ file: realpathSync(path), stamp, module });
}
