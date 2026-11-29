/**
 * The Deflate index engine the API loads (decision 0063): its size and SHA-256, written by
 * `scripts/build-deflate-wasm.mjs` together with `wasm/deflate-index.wasm`. The API refuses any other file.
 */
export const DEFLATE_WASM = {
  toolchain: '1.99.0',
  sizeBytes: 65824,
  sha256: 'cf3be268926501bdee647dbf627d9093543e41706c82830b766a60b804c4d303',
} as const;
