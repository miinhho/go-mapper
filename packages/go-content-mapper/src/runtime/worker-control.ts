import { randomBytes } from "node:crypto";
import { Socket } from "node:net";
import type { ChildProcess } from "node:child_process";

// Wire values shared with internal/runtime/worker/control.go.
const StartupFailure = {
  BindingsFailed: 1,
  OpenFailed: 2,
  SharedMemoryFull: 3,
} as const;

// Descriptor 3 carries a concurrency byte and the fixed-width service name. Only startup
// failures travel back. GM_CONNECT proves readiness on the shared-memory path.
export function serviceName() {
  return "gomapper-" + randomBytes(24).toString("hex");
}

export function openControl(
  child: ChildProcess,
  service: string,
  concurrency: number,
  controller: AbortController,
) {
  const pipe = child.stdio[3];
  if (!(pipe instanceof Socket)) {
    // Failed spawns may have no streams. The child reports the original error.
    return;
  }
  pipe.once("data", (data: Buffer) => {
    const error = startupError(data[0]);
    if (error) {
      controller.abort(error);
    }
  });
  // A worker may exit in a Go initializer without reading the service name.
  // Preserve its exit code or signal if the write races that exit.
  pipe.on("error", () => {});
  const frame = Buffer.alloc(1 + service.length);
  frame[0] = concurrency;
  frame.write(service, 1, "ascii");
  pipe.write(frame);
  return pipe;
}

function startupError(status: number) {
  switch (status) {
    case StartupFailure.BindingsFailed:
      return Object.assign(new Error("Cannot prepare Go bindings. Rebuild the worker assets."), {
        code: "GM_BINDINGS",
        stage: "bindings",
      });
    case StartupFailure.OpenFailed:
      return Object.assign(
        new Error("Cannot open the Go IPC service. Check the worker's stderr and shared memory permissions."),
        {
          code: "GM_IPC_OPEN",
          stage: "ipc.open",
        },
      );
    case StartupFailure.SharedMemoryFull:
      return Object.assign(new Error("Insufficient shared memory for Go IPC. Check /dev/shm capacity."), {
        code: "GM_SHM_FULL",
        stage: "ipc.open",
      });
  }
}
