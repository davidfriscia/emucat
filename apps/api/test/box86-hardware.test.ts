import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Source, fields, list, literal } from '../scripts/box86-hardware/c-initializers.js';
import { canonicalProfile, generateProfile } from '../scripts/box86-hardware/generate.js';
import { Config } from '../src/box86-hardware/config.js';
import { inspectConfig } from '../src/box86-hardware/inspect.js';
import { releases } from '../src/box86-hardware/profile.js';
import { loadProfile } from '../src/box86-hardware/profiles.js';
import type { Release } from '../src/box86-hardware/profile.js';

const versions = ['4.2.1', '5.3'] as const;
const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/box86-hardware/${name}.cfg`, import.meta.url), 'utf8');

function inspect(version: Release, text: string) {
  const result = inspectConfig(text, version, loadProfile(version));
  if (!result.hardware) throw new Error('Expected supported fixture profile.');
  return { ...result, hardware: result.hardware };
}

describe.each(versions)('source-based fixtures for 86Box %s', (version) => {
  const newer = version === '5.3';

  it('resolves IBM PC memory limits, Intel 8088 tuple and CPU-specific FPU', () => {
    const r = inspect(version, fixture('ibmpc'));
    expect(r.profile).toMatchObject({ status: 'versionMatched', source: releases[version] });
    expect(r.hardware.system).toMatchObject({
      resolution: 'explicit',
      value: {
        id: 'ibmpc',
        architecture: 'x86',
        chipset: { label: 'Discrete' },
        buses: ['CASSETTE', 'ISA'],
      },
    });
    expect(r.hardware.processor.value).toMatchObject({
      family: { id: '8088' },
      manufacturer: 'Intel',
      selectionLabel: '4.77',
      clockHz: 4772728,
      nominalBusHz: 4772728,
      multiplier: 1,
      fpu: { value: { id: '8087' } },
    });
    expect(r.hardware.memory).toMatchObject({
      configuredBytes: { value: 655360 },
      loaderBytes: { value: 65536, resolution: 'derived' },
      constraints: { minBytes: 16384, maxBytes: 65536, stepBytes: 16384 },
    });
    expect(r.hardware.firmware).toMatchObject({ status: 'expected' });
    expect(r.hardware.firmware.candidates?.[0]?.files[0]).toBe(
      newer
        ? 'roms/machines/ibmpc/BIOS_IBM5150_19OCT81_5700671_U33.BIN'
        : 'roms/machines/ibmpc/BIOS_5150_24APR81_U33.BIN',
    );
  });

  it('resolves an AT and clamps MFM geometry without opening either image', () => {
    const r = inspect(version, fixture('ibmat'));
    expect(r.hardware.system.value?.family.id).toBe('MACHINE_TYPE_286');
    expect(r.hardware.processor.value?.clockHz).toBe(8000000);
    expect(r.hardware.drives).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'hdd',
          slot: 1,
          state: 'configured',
          address: { value: { kind: 'legacy', unit: 1 }, resolution: 'explicit', line: 15 },
          geometry: expect.objectContaining({
            value: { cylinders: 1024, heads: 15, sectorsPerTrack: 26 },
          }),
          nominalBytes: expect.objectContaining({ value: 204472320 }),
        }),
        expect.objectContaining({
          kind: 'hdd',
          slot: 2,
          address: expect.objectContaining({
            value: { kind: 'scsi', bus: 0, target: 5 },
          }),
        }),
      ]),
    );
    expect(r.hardware.firmware.candidates?.[0]?.files).toHaveLength(2);
    expect(JSON.stringify(r)).not.toMatch(/disk-one|disk-two/);
  });

  it('forces fixed onboard PC1512 video without activating the declared expansion card', () => {
    const r = inspect(version, fixture('pc1512'));
    expect(r.declared.selectors).toContainEqual(
      expect.objectContaining({ key: 'gfxcard', value: 'cga' }),
    );
    expect(r.hardware.devices[0]).toMatchObject({
      category: 'video',
      origin: 'integrated',
      state: 'conditional',
      device: { value: { id: 'vid_1512' } },
    });
    expect(r.diagnostics.map(({ code }) => code)).toContain('fixed_internal_video');
    expect(r.hardware.processor.value?.clockHz).toBe(8000000);
  });

  it('distinguishes the Deskpro 386 machine from 5.3 migration and BIOS fallback', () => {
    const r = inspect(version, fixture('deskpro'));
    expect(r.hardware.system.value?.id).toBe(newer ? 'deskpro386' : 'deskpro386_05_1988');
    expect(r.hardware.processor.value).toMatchObject({
      family: { id: 'i386dx_deskpro386' },
      clockHz: 25000000,
      fpu: { value: { id: '387' } },
    });
    if (newer) {
      expect(r.hardware.firmware.bios).toMatchObject({
        value: 'deskpro386',
        resolution: 'derived',
      });
      expect(r.hardware.firmware.candidates).toContainEqual(
        expect.objectContaining({
          id: 'deskpro386',
          files: ['roms/machines/deskpro386/1988-05-10.json.bin'],
        }),
      );
      expect(r.diagnostics.map(({ code }) => code)).toContain('bios_selector_fallback');
    }
  });

  it('describes the MCA bus, legacy SCSI addressing and incompatible ISA audio without implying activation', () => {
    const r = inspect(version, fixture('mca'));
    expect(r.hardware.system.value?.buses).toContain('MCA');
    expect(r.hardware.processor.value?.clockHz).toBe(16000000);
    expect(r.hardware.drives[0]?.address?.value).toEqual({ kind: 'scsi', bus: 0, target: 6 });
    expect(r.hardware.devices).toContainEqual(
      expect.objectContaining({ category: 'sound', slot: 1, state: 'conditional' }),
    );
    expect(r.diagnostics.map(({ code }) => code)).toContain('machine_bus_mismatch');
    if (newer)
      expect(r.hardware.devices).toContainEqual(
        expect.objectContaining({
          category: 'keyboard',
          device: expect.objectContaining({
            value: expect.objectContaining({ id: 'keyboard_ps2' }),
          }),
        }),
      );
  });

  it('resolves the 486 next-faster row and FPU fallback across the MR BIOS migration', () => {
    const r = inspect(version, fixture('optisx'));
    expect(r.hardware.system.value?.id).toBe(newer ? 'ami495' : 'mr495');
    expect(r.hardware.processor.value).toMatchObject({
      type: 'CPU_i486DX',
      clockHz: 33333333,
      fpu: { value: { id: 'internal' }, resolution: 'derived' },
    });
  });

  it('reports Socket 7 device defaults, controller migrations, and storage media intent', () => {
    const r = inspect(version, fixture('socket7'));
    const { devices, drives, memory } = r.hardware;
    expect(memory.loaderBytes.value).toBe((newer ? 300000 : 262144) * 1024);
    expect(memory.constraints?.stepBytes).toBe((newer ? 4096 : 8192) * 1024);
    expect(devices[0]).toMatchObject({
      origin: 'expansion',
      state: 'conditional',
      device: { value: { id: 'px_trio64_pci' } },
      videoMemoryBytes: { value: 2097152 },
      firmware: [{ files: ['roms/video/s3/86c764x1.bin'] }],
    });
    expect(devices[1]).toMatchObject({ device: { value: { id: 'cga' } } });
    expect(devices.find((d) => d.category === 'sound' && d.slot === 1)).toMatchObject({
      fmModel: 'FM_YMF262',
      options: { base: { value: 0x220, resolution: 'explicit' } },
    });
    expect(devices.find((d) => d.category === 'sound' && d.slot === 2)?.device.value?.id).toBe(
      'adlib',
    );
    expect(devices.find((d) => d.category === 'hdc' && d.slot === 1)?.device.value?.id).toBe(
      'piix3',
    );
    expect(
      devices.find(
        (d) =>
          d.category === (newer ? 'hdc' : 'legacyController') && d.device.value?.id === 'ide_ter',
      ),
    ).toBeDefined();
    expect(devices.find((d) => d.category === 'network' && d.slot === 1)?.device.value?.id).toBe(
      'ne2k8',
    );
    expect(drives[0]).toMatchObject({
      nominalBytes: { value: 528482304 },
      address: { value: { channel: 0, device: 1 } },
      media: 'referenced',
    });
    expect(drives[1]).toMatchObject({ state: 'disabled', media: 'none' });
    expect(drives.find((d) => d.kind === 'floppy')).toMatchObject({
      model: { value: { id: newer ? '35_2hd' : '35_2hd_ps2' } },
    });
    expect(drives.filter((d) => d.kind === 'optical')).toMatchObject([
      {
        speedMultiplier: { value: 8, resolution: 'defaulted' },
        media: 'referenced',
        model: { value: { id: newer ? 'goldstar_r560b' : '86BOX_CD-ROM_1.00' } },
      },
    ]);
    expect(drives.find((d) => d.kind === 'zip')?.model?.value?.label).toMatch(/ZIP 250/);
    expect(drives.find((d) => d.kind === 'mo')?.address?.value).toEqual({
      kind: 'scsi',
      bus: 2,
      target: 5,
    });
    expect(drives.some((d) => d.kind === 'removable')).toBe(false);
    expect(JSON.stringify(r)).not.toMatch(
      /previously-mounted|primary\.img|shadowed\.img|disc\.iso/,
    );
    const defaults = inspect(version, fixture('socket7').replace('memory = 2', ''));
    expect(defaults.hardware.devices[0]?.options?.memory).toMatchObject({
      value: 4,
      resolution: 'defaulted',
    });
    expect(defaults.hardware.devices[0]?.videoMemoryBytes?.value).toBe(4194304);
  });

  it('resolves a Slot 1 system with a PCI NIC and ATAPI drive', () => {
    const { hardware } = inspect(version, fixture('slot1'));
    expect(hardware.system.value).toMatchObject({ id: 'p3bf', chipset: { label: 'Intel 440BX' } });
    expect(hardware.processor.value).toMatchObject({
      family: { id: 'pentium2_deschutes' },
      clockHz: 350000000,
    });
    expect(hardware.devices).toContainEqual(
      expect.objectContaining({
        category: 'network',
        device: expect.objectContaining({
          value: { id: 'ne2kpci', label: 'Realtek RTL8029AS' },
        }),
      }),
    );
    expect(hardware.drives.find((drive) => drive.kind === 'optical')).toMatchObject({
      bus: { value: 'atapi' },
      address: { value: { kind: 'ide', channel: newer ? 0 : 1, device: 0 } },
    });
  });

  it('uses the release-specific ASUS P/I-P55T2P4 CPU bus ceiling', () => {
    const { hardware } = inspect(version, fixture('p55t2p4-cpu'));
    expect(hardware.processor.value).toMatchObject({
      family: { id: 'winchip2' },
      clockHz: newer ? 240000000 : 250000000,
      nominalBusHz: newer ? 60000000 : 83333333,
    });
  });

  it('ignores the final unterminated assignment like the native Windows loader', () => {
    const original = '[Machine]\r\nmachine = ibmpc\r\n[Video]\r\ngfxcard = cga';
    const { hardware, diagnostics, declared } = inspect(version, original);
    expect(hardware.devices[0]?.device.value?.id).toBe('none');
    expect(declared.selectors.map(({ key }) => key)).not.toContain('gfxcard');
    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'unterminated_final_line_ignored',
        line: 4,
      }),
    );
    expect(inspect(version, `${original}\r\n`).hardware.devices[0]?.device.value?.id).toBe('cga');
  });

  it('does not present malformed geometry, unknown IDs or absent data as initialized hardware', () => {
    const r = inspect(
      version,
      `[Machine]\nmachine = invented_machine\nmem_size = nope\n[Video]\ngfxcard = invented_gpu\ngfxcard_2 = none\n[Hard disks]\nhdd_01_parameters = 63, 16, nonsense\nhdd_01_fn = C:\\private\\disk.img\n`,
    );
    expect(r.hardware.system).toMatchObject({ value: null, resolution: 'unknown' });
    expect(r.hardware.memory.configuredBytes.value).toBeNull();
    expect(r.hardware.devices[0]?.state).toBe('unknown');
    expect(r.hardware.devices[1]?.state).toBe('disabled');
    expect(r.hardware.drives[0]).toMatchObject({ state: 'unknown', media: 'unknown' });
    expect(r.diagnostics.map((d) => d.code)).toEqual(
      expect.arrayContaining([
        'unknown_machine_id',
        'unknown_device_id',
        'malformed_integer',
        'malformed_hdd_parameters',
      ]),
    );
    expect(JSON.stringify(r)).not.toContain('private');
  });
});

it('reuses zero-valued 5.3 controller slots after unknown selectors without substituting a board', () => {
  const r = inspect('5.3', fixture('controller-migration'));
  expect(r.declared.selectors).toContainEqual(
    expect.objectContaining({
      key: 'hdc_1',
      value: 'obsolete_controller',
    }),
  );
  expect(
    r.hardware.devices
      .filter(({ category }) => category === 'hdc')
      .map(({ device }) => device.value?.id),
  ).toEqual(['ide_ter', 'ide_qua', 'none', 'none']);
  expect(r.diagnostics.map(({ code }) => code)).toEqual(
    expect.arrayContaining(['unknown_device_id', 'unknown_legacy_hdc_id']),
  );
  const modernOnly = inspect(
    '5.3',
    '[Machine]\nmachine = ibmpc\n[Storage controllers]\nhdc_1 = obsolete_controller\n',
  );
  expect(modernOnly.hardware.devices.find(({ category }) => category === 'hdc')).toMatchObject({
    device: { value: null, resolution: 'unknown' },
  });
});

it('preserves first exact matches and follows the release integer readers without exposing diagnostics values', () => {
  const cfg = new Config(
    '\uFEFF;ignored\n[Machine]\nmem_size = 0100\nmem_size = 1024\n[gEnErAl]\nflag = true\n[Machine]\ncpu_speed = 0\n[General]\nflag = true\n[Video]\nxga = garbage\n',
  );
  expect(cfg.get('Machine', 'cpu_speed')).toBeUndefined();
  expect(cfg.int('Machine', 'mem_size', 1, '4.2.1')).toMatchObject({ value: 64, line: 3 });
  expect(cfg.int('General', 'flag', 2, '5.3')).toMatchObject({ value: 1, resolution: 'explicit' });
  expect(cfg.int('General', 'flag', 2, '4.2.1')).toMatchObject({ value: 0, resolution: 'derived' });
  expect(cfg.int('Video', 'xga', 1, '5.3')).toMatchObject({ value: 0, resolution: 'derived' });
  expect(cfg.int('video', 'xga', 1, '5.3')).toMatchObject({ value: 1, resolution: 'defaulted' });
  expect(cfg.diagnostics.map((d) => d.code)).toEqual([
    'shadowed_key',
    'shadowed_section',
    'malformed_integer',
    'malformed_integer',
  ]);
});

it('keeps unsupported versions declared-only with no substituted default', () => {
  const report = inspectConfig(fixture('socket7'), '5.3.1', loadProfile('5.3.1'));
  expect(report).toMatchObject({
    level: 'declared',
    profile: { status: 'unsupported' },
    hardware: null,
  });
  expect(report.declared.selectors).toContainEqual(
    expect.objectContaining({ key: 'machine', value: 'p55t2p4' }),
  );
  expect(report.declared.storage[0]).toMatchObject({ mediaReference: true });
  expect(JSON.stringify(report)).not.toContain('primary.img');
});

it('preserves absent defaults, 5.3 native removable types, and ambiguous input diagnostics', () => {
  const missing = inspect('4.2.1', '[General]\n');
  expect(missing.hardware.system).toMatchObject({
    value: { id: 'ibmpc' },
    resolution: 'defaulted',
  });
  expect(missing.hardware.memory.loaderBytes).toMatchObject({
    value: 65536,
    resolution: 'defaulted',
  });
  expect(missing.hardware.devices[0]?.state).toBe('disabled');
  const removable = inspect(
    '5.3',
    '[Other removable devices]\nrdisk_01_parameters = 0, scsi\nrdisk_01_image_path = wp://X:/personal/mo.img\n',
  );
  expect(removable.hardware.drives.at(-1)).toMatchObject({
    kind: 'removable',
    model: { value: { id: '0' } },
    media: 'referenced',
    writeProtected: true,
  });
  expect(
    inspect('5.3', '[Machine]\ncpu_family = 8088\ncpu_speed = 4772728\ncpu_multi = 1,5\n')
      .diagnostics,
  ).toContainEqual(expect.objectContaining({ code: 'numeric_prefix', subject: 'cpu_multi' }));
});

it('extracts ordered rows and keeps conditional evidence while ignoring header include guards', () => {
  const source = new Source(
    'sample.h',
    `/* { fake } */
#ifndef TEST_H
#define TEST_H
const struct item rows[] = {
  { .id = "alpha,}", .children = { 1, 2 } },
#ifdef TEST_DEV
  { .id = "beta", .children = {} },
#endif
};
#endif`,
  );
  const rows = source.array('rows')!;
  expect(rows.map((row) => literal(fields(row).get('id')?.text))).toEqual(['alpha,}', 'beta']);
  expect(list(fields(rows[0]!).get('children')!).map((item) => item.text)).toEqual(['1', '2']);
  expect(source.conditions(rows[0]!.offset)).toBeUndefined();
  expect(source.conditions(rows[1]!.offset)).toEqual(['#ifdef TEST_DEV']);
  expect(source.evidence(rows[1]!.offset, 'rows')).toMatchObject({ path: 'sample.h', line: 7 });
});

it.each(versions)('bundled %s profile bytes match the listed digest and pin', (version) => {
  const bytes = readFileSync(
    new URL(`../src/box86-hardware/profiles/${version}.json`, import.meta.url),
  );
  const matched = loadProfile(version)!;
  expect(matched.profile.upstream).toMatchObject(releases[version]);
  expect(canonicalProfile(matched.profile)).toBe(bytes.toString('utf8'));
  expect(matched.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
});

const sourceRoot = process.env.BOX86_SOURCE_ROOT;
it.skipIf(!sourceRoot).each(versions)(
  'regenerates %s twice from its pinned source with the same exact bytes',
  (version) => {
    const root = new URL(`../src/box86-hardware/profiles/${version}.json`, import.meta.url);
    const first = canonicalProfile(generateProfile(`${sourceRoot}/v${version}`, version));
    expect(first).toBe(canonicalProfile(generateProfile(`${sourceRoot}/v${version}`, version)));
    expect(first).toBe(readFileSync(root, 'utf8'));
  },
  30000,
);
