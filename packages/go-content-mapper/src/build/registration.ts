import { bindingKey } from "../prebuilt.js";

export interface GoImport {
  importer: string;
  specifier: string;
  binding: string;
}

// Both keys are relative to the app. Separate importers can use the same specifier.
export function registrationSource(imports: GoImport[]) {
  const entries = new Map<string, string>();

  for (const { importer, specifier, binding } of imports) {
    const key = bindingKey(importer, specifier);
    const previous = entries.get(key);
    if (previous && previous !== binding) {
      throw new Error("Ambiguous Go import " + key);
    }

    entries.set(key, binding);
  }

  const ordered = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `export default new Map(${JSON.stringify(ordered)});\n`;
}
