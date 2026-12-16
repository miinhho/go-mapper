import assert from "node:assert/strict";
import { withOptions } from "go-content-mapper";
import { api, mib, until } from "./api.mjs";

const pid = await api.PID();
process.send(pid);
process.on("message", async ({ command, index, parallel }) => {
  switch (command) {
    case "burst": {
      const outcomes = await Promise.all(
        Array.from({ length: parallel }, async (_, lane) => {
          const data = new Uint8Array((8 * mib) / parallel).fill(index * parallel + lane + 1);
          try {
            assert.deepEqual(await api.Echo(data), data);
            return 0;
          } catch (error) {
            assert.equal(error.code, "GM_SHM_FULL", String(error));
            return 1;
          }
        }),
      );
      assert.equal(await api.PID(), pid);
      process.send(outcomes.reduce((a, b) => a + b));
      return;
    }
    case "cancel": {
      const controller = new AbortController();
      const ready = Promise.withResolvers();
      const pending = withOptions(api.Pause, { signal: controller.signal })(() => ready.resolve());
      await Promise.race([ready.promise, pending]);
      controller.abort();
      await assert.rejects(pending, { name: "AbortError" });
      await until(async () => (await api.Blocked()) === 0, "cancellation");
      process.send(await api.PID());
      return;
    }
    case "kill": {
      const ready = Promise.withResolvers();
      const pending = api.Pause(() => ready.resolve());
      await Promise.race([ready.promise, pending]);
      process.kill(pid, "SIGKILL");
      await assert.rejects(pending, /Go worker stopped/);
      process.send(pid);
      return;
    }
    case "check": {
      const data = new Uint8Array(1024).fill(index + 1);
      assert.deepEqual(await api.Echo(data), data);
      process.send(await api.PID());
      return;
    }
    default:
      throw Error(command);
  }
});
