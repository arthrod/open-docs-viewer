/**
 * What a renderer's Worker brings along and a Deno process downloads instead: a Worker may not
 * compile WebAssembly while it runs, nor import a module by its address. scripts/build-renderers.ts fills this in.
 */
// deno-lint-ignore-file no-explicit-any -- The build injects engine namespaces whose generated exports have no shared types in Deno.
export const bundled: {
  wordcraft?: WebAssembly.Module;
  opendoc?: WebAssembly.Module;
  betteroffice?: { yrs: any; editor: any; layout: any; render: any; fonts: any; wasmEdit: any; wasm: WebAssembly.Module };
  docxodus?: any;
  /** How many documents' layouts to keep: one, in a Worker's 128 MB. */
  layouts?: number;
} = {};
