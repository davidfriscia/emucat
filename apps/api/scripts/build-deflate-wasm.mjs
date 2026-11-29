#!/usr/bin/env node
/**
 * Builds the Deflate index engine's WebAssembly (decision 0063) reproducibly, and records its SHA-256.
 *
 *   node scripts/build-deflate-wasm.mjs           build, then replace wasm/deflate-index.wasm and its recorded hash
 *   node scripts/build-deflate-wasm.mjs --check   build, then fail unless the result is byte-for-byte the committed one
 *
 * See `wasm-build.mjs` for how the build is made reproducible.
 */
import { buildWasm } from './wasm-build.mjs';

buildWasm('deflate');
