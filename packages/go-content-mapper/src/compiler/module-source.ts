import type { ModuleExports } from "../contract.js";

export function moduleSource(
  { names, constants = [], unsupported = [] }: ModuleExports,
  binding?: { imports: string; expression: string },
): string {
  const lines = ["export {};"];
  if (names.length > 0) {
    if (!binding) {
      throw new Error("Go exports require a runtime binding");
    }

    lines.push(binding.imports, `const call = ${binding.expression};`);
    for (const name of names) {
      lines.push(`export const ${name} = (...args) => call(${JSON.stringify(name)}, args);`);
    }
  }

  for (const { name, literal } of constants) {
    lines.push(`export const ${name} = ${literal};`);
  }

  for (const { name, reason } of unsupported) {
    lines.push(
      `export const ${name} = globalThis.Object.freeze({ unsupportedGoExport: ${JSON.stringify(reason)} });`,
    );
  }

  return lines.join("\n");
}
