import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { supportedRelease } from '../../src/box86-hardware/profile.js';
import { canonicalProfile, generateProfile } from './generate.js';

async function main() {
  const { values } = parseArgs({
    options: {
      version: { type: 'string' },
      source: { type: 'string' },
      output: { type: 'string' },
      check: { type: 'boolean' },
    },
  });
  const { version, source, output, check } = values;
  if (!version || !supportedRelease(version) || !source || !output)
    throw new Error(
      'Usage: hardware:generate --version <supported release> --source <checkout> --output <json> [--check]',
    );
  const working = process.env.INIT_CWD ?? process.cwd();
  const profile = generateProfile(resolve(working, source), version);
  const canonical = canonicalProfile(profile);
  if (check) {
    if ((await readFile(resolve(working, output), 'utf8')) !== canonical)
      throw new Error('Generated profile does not match the output file.');
  } else {
    await writeFile(resolve(working, output), canonical);
  }
  console.log(
    `${check ? 'Verified' : 'Generated'} ${version}: ${profile.machines.length} machines, ${profile.cpuFamilies.length} CPU families, ${profile.extraction.unresolved.length} extraction findings.`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Profile generation failed.');
  process.exitCode = 1;
});
