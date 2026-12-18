import { cp, mkdir } from "node:fs/promises";

if (process.env.NEXT_STANDALONE === "1") {
  await mkdir(".next/standalone/.go-mapper", { recursive: true });
  await Promise.all([
    cp(".go-mapper/turbopack", ".next/standalone/.go-mapper/turbopack", { recursive: true }),
    cp(".next/static", ".next/standalone/.next/static", { recursive: true }),
  ]);
}
