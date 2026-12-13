import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../packages/go-content-mapper/src/", import.meta.url));
const dependencies: Record<string, string[]> = {
  "contract.ts": ["types"],
  types: [],
  runtime: ["contract.ts", "types"],
  compiler: ["contract.ts"],
  build: ["compiler", "contract.ts"],
  "content-mapper": ["compiler", "contract.ts"],
  adapters: ["compiler", "contract.ts", "runtime", "build"],
  cli: ["build", "adapters"],
};

function layer(file: string) {
  return relative(root, file)
    .split(sep)[0]
    .replace(/^contract\.js$/, "contract.ts");
}

interface Context {
  filename: string;
  report(issue: { node: object; message: string }): void;
}

function create(context: Context) {
  const from = layer(context.filename);
  const allowed = dependencies[from];

  function check(node: { value?: unknown } | null) {
    if (!node || typeof node.value !== "string" || !node.value.startsWith(".")) {
      return;
    }

    const to = layer(resolve(dirname(context.filename), node.value));
    if (to !== from && !allowed?.includes(to)) {
      context.report({
        node,
        message: `${from} cannot depend on ${to}. Check the package boundaries in tools/oxlint.ts.`,
      });
    }
  }

  return {
    ImportDeclaration(node: { source: object }) {
      check(node.source);
    },
    ExportNamedDeclaration(node: { source: object | null }) {
      check(node.source);
    },
    ExportAllDeclaration(node: { source: object }) {
      check(node.source);
    },
    ImportExpression(node: { source: object }) {
      check(node.source);
    },
  };
}

export default {
  meta: { name: "mapper" },
  rules: { "module-boundaries": { create } },
};
