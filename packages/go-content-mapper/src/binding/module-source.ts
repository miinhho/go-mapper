import type { ModuleExports, RuntimeMetadata } from "../contract.js";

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

export function developmentSource(
  module: ModuleExports & RuntimeMetadata,
  location: { path: string } | { file: string; root?: string },
  stamp: string,
  runtime: string | { imports: string },
) {
  if (!module.names.length) {
    return moduleSource(module);
  }
  // Serialize only runtime metadata. Bundlers may attach additional fields.
  const { rules, schema, signatures, constantDigest, package: pkg, dependencies } = module;
  const metadata: RuntimeMetadata = { rules, schema, signatures, constantDigest, package: pkg, dependencies };
  return moduleSource(module, {
    imports:
      typeof runtime === "string" ? `import { bind } from ${JSON.stringify(runtime)};` : runtime.imports,
    expression: `bind(${JSON.stringify({ ...location, stamp, module: metadata })})`,
  });
}
