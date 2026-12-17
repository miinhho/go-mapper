export const manifestName = "manifest.json";
export const manifestFormat = "go-content-mapper/2";
export const registrationName = "register.mjs";

// The same relative specifier can point to different Go packages.
export function bindingKey(importer: string, specifier: string) {
  return JSON.stringify([importer, specifier]);
}
