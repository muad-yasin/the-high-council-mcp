// This build has no enrolled controller, signing material, grant reader,
// credential resolver or enabled sender. Tests substitute this one module
// at module resolution in a separate, network-isolated process.
export function enrolled() { return null; }

export function transmit() {
  throw Object.assign(new Error('Live experiment disabled'), { controlFlow: true });
}
