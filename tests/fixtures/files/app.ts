import { argv } from "node:process";
import { FileDigest, type Digest } from "./digest.go";

try {
  const digest: Digest = await FileDigest(argv[2]);
  console.log(JSON.stringify({ ...digest, size: digest.size.toString() }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
