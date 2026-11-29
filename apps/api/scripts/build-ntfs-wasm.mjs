#!/usr/bin/env node
/**
 * Builds the NTFS reader's WebAssembly (decision 0062) reproducibly, and records its SHA-256.
 *
 *   node scripts/build-ntfs-wasm.mjs           build, then replace wasm/ntfs-reader.wasm and its recorded hash
 *   node scripts/build-ntfs-wasm.mjs --check   build, then fail unless the result is byte-for-byte the committed one
 *
 * See `wasm-build.mjs` for how the build is made reproducible.
 */
import { buildWasm } from './wasm-build.mjs';

buildWasm('ntfs');
