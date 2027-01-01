import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs, TextDecoder } from 'node:util';
import { configByteLimit } from './config.js';
import { describe86BoxHardware } from './inspect.js';
import type { HardwareDescription } from './inspect.js';
import { releases } from './profile.js';
import { loadProfile } from './profiles.js';

const usage = `Usage:
  pnpm hardware:inspect --version <version> --config <file> [--format text|json]
  pnpm hardware:inspect --list [--format text|json]`;

async function readConfig(path: string) {
  const file = await open(resolve(process.env.INIT_CWD ?? process.cwd(), path), 'r');
  try {
    const stats = await file.stat();
    if (!stats.isFile() || stats.size > configByteLimit)
      throw new Error('Expected a regular CFG file no larger than 1 MiB.');
    const buffer = Buffer.alloc(stats.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== stats.size) throw new Error('Configuration length changed during the read.');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
  } finally {
    await file.close();
  }
}

function human(report: HardwareDescription): string {
  const { profile, hardware, declared, diagnostics } = report;
  const output = [`86Box ${profile.declaredVersion} — ${profile.status}`];
  if (profile.status !== 'unsupported') {
    output.push(
      `Source: ${profile.source.tag} ${profile.source.commit}`,
      `Profile SHA-256: ${profile.sha256}`,
    );
    output.push(
      'Matched by declared version; executable identity and runtime state are not verified.',
    );
  }
  if (!hardware) {
    output.push('Declared configuration only (no matching profile).');
    for (const selector of declared.selectors)
      output.push(`  ${selector.section}.${selector.key}: ${selector.value ?? '(redacted)'}`);
    for (const item of declared.storage)
      output.push(
        `  ${item.slot}: ${item.type ?? item.parameters?.join(', ') ?? 'type unknown'}; media referenced: ${item.mediaReference}`,
      );
  } else {
    const s = hardware.system.value,
      c = hardware.processor.value;
    output.push(`System: ${s?.label ?? 'Unknown'}${s?.chipset ? ` / ${s.chipset.label}` : ''}`);
    if (s?.buses.length) output.push(`Buses: ${s.buses.join(', ')}`);
    output.push(
      `CPU: ${c ? `${[c.manufacturer, c.family?.label ?? c.familyId, c.selectionLabel && `(${c.selectionLabel})`].filter(Boolean).join(' ') || 'Unknown'}${c.clockHz === undefined ? '' : `, ${c.clockHz} Hz`}; FPU: ${c.fpu.value?.label ?? c.declaredFpuId ?? 'Unknown'}` : 'Unknown'}`,
    );
    output.push(
      `RAM: ${hardware.memory.bytes.value === null ? 'Unknown' : `${hardware.memory.bytes.value} bytes`}`,
    );
    for (const d of hardware.devices.filter(
      (item) => item.state !== 'disabled' || item.device.line,
    )) {
      output.push(
        `${d.category}:${d.slot}: ${d.device.value?.label ?? d.requestedId ?? 'Unknown'} (${d.state}${d.origin === 'integrated' ? ', integrated' : ''})${d.variant ? `; ${d.variant.label}` : ''}${d.videoMemoryBytes?.value ? `; ${d.videoMemoryBytes.value} bytes VRAM` : ''}`,
      );
    }
    for (const d of hardware.drives)
      output.push(
        `${d.kind}:${d.slot}: ${d.model?.value?.label ?? d.bus?.value ?? 'Unknown'} (${d.state}); media ${d.media}${d.nominalBytes?.value ? `; ${d.nominalBytes.value} nominal bytes` : ''}`,
      );
    if (hardware.firmware.bios?.value)
      output.push(`BIOS selector: ${hardware.firmware.bios.value} (not observed)`);
    output.push(`Firmware requirements: ${hardware.firmware.status}`);
  }
  if (diagnostics.length) {
    output.push('Diagnostics:');
    for (const d of diagnostics)
      output.push(
        `  ${d.code}${d.subject ? ` [${d.subject}]` : ''}${d.line ? ` at line ${d.line}` : ''}`,
      );
  }
  return output.join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      config: { type: 'string' },
      version: { type: 'string' },
      format: { type: 'string' },
      list: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) return console.log(usage);
  if (values.format !== undefined && values.format !== 'json' && values.format !== 'text')
    throw new Error('Expected --format text or json.');
  if (values.list && !values.config && !values.version) {
    const profiles = Object.keys(releases).map((version) => {
      const { profile, sha256 } = loadProfile(version)!;
      return { version, source: profile.upstream, sha256 };
    });
    console.log(
      values.format === 'json'
        ? JSON.stringify(profiles, null, 2)
        : profiles
            .map((p) => `${p.version}  ${p.source.tag}  ${p.source.commit}  ${p.sha256}`)
            .join('\n'),
    );
    return;
  }
  if (!values.config || !values.version || values.list) throw new Error(usage);
  if (!/^[0-9][A-Za-z0-9.+_-]{0,63}$/.test(values.version))
    throw new Error('Expected an emulator version identifier.');
  const report = describe86BoxHardware(await readConfig(values.config), values.version);
  console.log(values.format === 'json' ? JSON.stringify(report, null, 2) : human(report));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Inspection failed.');
  process.exitCode = 1;
});
