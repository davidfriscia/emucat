/**
 * The NTFS reader the API loads (decision 0062): its size and SHA-256, written by
 * `scripts/build-ntfs-wasm.mjs` together with `wasm/ntfs-reader.wasm`. The API refuses any other file.
 */
export const NTFS_WASM = {
  toolchain: '1.99.0',
  sizeBytes: 156445,
  sha256: '0e784715d4f76c231feda7243511c2be0c991c60088796049691056810b04080',
} as const;
