import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { consumer } from "../support/consumer.js";
import { waitUntil } from "../support/go-project.js";

function stopped(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

test("Node watch serves Go revisions and recovers from a broken sibling in an installed package", async () => {
  const { directory, put, read, mod } = await consumer();
  const api = (value: string) => `package labels
import ("os"; _ "embed")
//go:embed message.txt
var message string
var suffix string
func PID() int32 { return int32(os.Getpid()) }
func Value() string {return "${value}"+message+label()+suffix}
`;
  await put("src/api.go", api("A"));
  await put("src/message.txt", "1");
  await put("src/helper.go", 'package labels\nfunc label() string {return "x"}\n');
  await put(
    "src/main.ts",
    `import {existsSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {Value,PID} from "./api.go";
const end=Date.now()+100000;
while(Date.now()<end && !existsSync("stop")){
 await delay(50);
 if(!existsSync("request"))continue;
 const id=readFileSync("request","utf8");
 if(!id || existsSync(id))continue;
 let result;
 try{result={value:await Value(),pid:await PID()}}
 catch(error){result={error:String(error)}}
 writeFileSync(id+".tmp",JSON.stringify(result));
 renameSync(id+".tmp",id);
}
writeFileSync("done","");`,
  );
  const watcher = spawn(
    process.execPath,
    ["--watch", "--import", "go-content-mapper/register", "src/main.ts"],
    { cwd: directory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let log = "";
  watcher.stdout.on("data", (data) => {
    log += data;
  });
  watcher.stderr.on("data", (data) => {
    log += data;
  });
  let id = 0;
  const request = async () => {
    const name = "reply-" + ++id;
    await put("request", name);
    await waitUntil(() => existsSync(join(directory, name)), name);
    return JSON.parse(await read(name)) as { error?: string; value?: string; pid?: number };
  };
  const value = async (expected: string, previous?: number) => {
    let result = await request();
    if (previous !== undefined && result.pid === previous) {
      await waitUntil(async () => {
        result = await request();
        return result.pid !== previous;
      }, "worker replacement for " + expected);
    }
    expect(result.value, result.error).toBe(expected);
    if (typeof result.pid !== "number" || result.pid <= 0) {
      throw new Error("Missing worker PID");
    }
    return result.pid;
  };
  const restart = async (old: number, expected: string) => {
    const next = await value(expected, old);
    expect(next).not.toBe(old);
    await waitUntil(() => stopped(old), "retired worker", 5000);
    return next;
  };
  let pid: number;
  try {
    pid = await value("A1x");
    await put("src/helper.go", "package labels\nfunc label(\n");
    await waitUntil(async () => {
      const result = await request();
      if (result.pid === pid) {
        return false;
      }
      expect(result.error).toContain("helper.go");
      return true;
    }, "invalid sibling diagnostic");
    await put("src/helper.go", 'package labels\nfunc label() string {return "y"}\n');
    pid = await restart(pid, "A1y");
    await put("src/extra.go", 'package labels\nfunc init(){suffix="!"}\n');
    pid = await restart(pid, "A1y!");
    await rm(join(directory, "src/extra.go"));
    pid = await restart(pid, "A1y");
    await put("src/message.txt", "2");
    pid = await restart(pid, "A2y");
    await put("go.mod", mod + "\n// edit\n");
    pid = await restart(pid, "A2y");
    await put("src/api.go", api("B"));
    pid = await restart(pid, "B2y");
  } catch (error) {
    throw new Error(String(error) + "\n" + log, { cause: error });
  } finally {
    await put("stop", "");
    try {
      await waitUntil(
        () => existsSync(join(directory, "done")) || watcher.exitCode !== null,
        "watch shutdown",
        8000,
      );
    } finally {
      if (watcher.exitCode === null && watcher.signalCode === null) {
        const closed = once(watcher, "close");
        watcher.kill();
        await closed;
      }
    }
  }
  await waitUntil(() => stopped(pid), "last worker", 5000);
}, 150000);
