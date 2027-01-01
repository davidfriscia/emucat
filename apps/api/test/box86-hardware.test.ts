import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Source, fields, list, literal } from '../scripts/box86-hardware/c-initializers.js';
import { canonicalProfile, generateProfile } from '../scripts/box86-hardware/generate.js';
import { Config } from '../src/box86-hardware/config.js';
import { describe86BoxHardware, inspectConfig } from '../src/box86-hardware/inspect.js';
import { releases } from '../src/box86-hardware/profile.js';
import { loadProfile } from '../src/box86-hardware/profiles.js';
import type { Release } from '../src/box86-hardware/profile.js';

const versions = ['4.2.1', '5.3'] as const;
const allReleases = Object.keys(releases).filter((key): key is Release =>
  Object.hasOwn(releases, key),
);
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
      bytes: { value: 655360, resolution: 'explicit' },
      constraints: { minBytes: 16384, maxBytes: 65536, stepBytes: 16384 },
    });
    expect(r.hardware.firmware).toMatchObject({ status: 'expected' });
    expect(r.hardware.firmware.candidates?.[0]?.files[0]).toBe(
      newer
        ? 'roms/machines/ibmpc/BIOS_IBM5150_19OCT81_5700671_U33.BIN'
        : 'roms/machines/ibmpc/BIOS_5150_24APR81_U33.BIN',
    );
  });

  it('describes AT MFM and SCSI geometry without clamping or opening either image', () => {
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
            value: { cylinders: 1024, heads: 16, sectorsPerTrack: 63 },
          }),
          nominalBytes: expect.objectContaining({ value: 528482304 }),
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

  it('describes the explicit PC1512 expansion selector alongside onboard capability', () => {
    const r = inspect(version, fixture('pc1512'));
    expect(r.declared.selectors).toContainEqual(
      expect.objectContaining({ key: 'gfxcard', value: 'cga' }),
    );
    expect(r.hardware.devices[0]).toMatchObject({
      category: 'video',
      origin: 'expansion',
      state: 'selected',
      device: { value: { id: 'cga' } },
    });
    expect(r.hardware.system.value?.integrated).toContainEqual(
      expect.objectContaining({
        category: 'video',
        device: expect.objectContaining({ id: 'vid_1512' }),
      }),
    );
    expect(r.hardware.processor.value).toBeNull();
    const omitted = inspect(version, fixture('pc1512').replace('gfxcard = cga\n', ''));
    expect(omitted.hardware.devices[0]?.device.value?.id).toBe('vid_1512');
  });

  it('distinguishes the Deskpro 386 alias without substituting a different BIOS selector', () => {
    const r = inspect(version, fixture('deskpro'));
    expect(r.hardware.system.value?.id).toBe(newer ? 'deskpro386' : 'deskpro386_05_1988');
    expect(r.hardware.processor.value).toMatchObject({
      family: { id: 'i386dx_deskpro386' },
      clockHz: 25000000,
      fpu: { value: { id: '387' } },
    });
    if (newer) {
      expect(r.hardware.firmware.bios).toMatchObject({
        value: 'deskpro386_05_1988',
        resolution: 'unknown',
      });
      expect(r.hardware.firmware.candidates).toContainEqual(
        expect.objectContaining({
          id: 'deskpro386',
          files: ['roms/machines/deskpro386/1988-05-10.json.bin'],
        }),
      );
      expect(r.diagnostics.map(({ code }) => code)).toContain('unresolved_bios_selector');
    }
  });

  it('describes the MCA bus, legacy SCSI addressing and incompatible ISA audio without implying activation', () => {
    const r = inspect(version, fixture('mca'));
    expect(r.hardware.system.value?.buses).toContain('MCA');
    expect(r.hardware.processor.value?.clockHz).toBe(16000000);
    expect(r.hardware.drives[0]?.address?.value).toEqual({ kind: 'scsi', bus: 0, target: 6 });
    expect(r.hardware.devices).toContainEqual(
      expect.objectContaining({ category: 'sound', slot: 1, state: 'selected' }),
    );
    expect(r.diagnostics.map(({ code }) => code)).not.toContain('machine_bus_mismatch');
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

  it('keeps a nonmatching 486 tuple and unknown FPU instead of finding a replacement', () => {
    const r = inspect(version, fixture('optisx'));
    expect(r.hardware.system.value?.id).toBe(newer ? 'ami495' : 'mr495');
    expect(r.hardware.processor.value).toMatchObject({
      family: { id: 'i486dx' },
      clockHz: 30000000,
      declaredFpuId: 'wrong-fpu',
      fpu: { value: null, resolution: 'unknown' },
    });
    expect(r.hardware.processor.value?.selectionLabel).toBeUndefined();
  });

  it('reports Socket 7 device defaults, controller migrations, and storage media intent', () => {
    const r = inspect(version, fixture('socket7'));
    const { devices, drives, memory } = r.hardware;
    expect(memory.bytes.value).toBe(300000 * 1024);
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
      configuration: {
        parameters: expect.arrayContaining([
          expect.objectContaining({
            key: 'base',
            value: { value: 0x220, resolution: 'explicit', line: expect.any(Number) },
          }),
        ]),
      },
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
      '3c503',
    );
    expect(drives[0]).toMatchObject({
      nominalBytes: { value: 528482304 },
      address: { value: { channel: 0, device: 1 } },
      media: 'referenced',
    });
    expect(drives[1]).toMatchObject({ state: 'configured', media: 'none' });
    expect(drives.find((d) => d.kind === 'floppy')).toMatchObject({
      model: { value: { id: newer ? '35_2hd' : '35_2hd_ps2' } },
    });
    expect(drives.filter((d) => d.kind === 'optical')).toMatchObject([
      {
        speedMultiplier: { value: 8, resolution: 'defaulted' },
        media: 'referenced',
        model: newer ? { value: { id: 'goldstar_r560b' } } : { value: null, resolution: 'unknown' },
      },
    ]);
    expect(drives.find((d) => d.kind === 'zip')?.model?.value?.label).toMatch(/ZIP 250/);
    expect(drives.find((d) => d.kind === 'mo')?.address?.value).toEqual({
      kind: 'scsi',
      bus: 2,
      target: 5,
    });
    expect(drives.some((d) => d.kind === 'removable')).toBe(newer);
    expect(JSON.stringify(r)).not.toMatch(
      /previously-mounted|primary\.img|shadowed\.img|disc\.iso/,
    );
    const defaults = inspect(version, fixture('socket7').replace('memory = 2', ''));
    expect(
      defaults.hardware.devices[0]?.configuration?.parameters.find(
        (option) => option.key === 'memory',
      ),
    ).toMatchObject({
      label: 'Memory size',
      value: { value: 4, resolution: 'defaulted' },
      choices: [
        { label: '1 MB', value: 1 },
        { label: '2 MB', value: 2 },
        { label: '4 MB', value: 4 },
      ],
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

  it('does not replace a declared CPU because of the release-specific board bus ceiling', () => {
    const { hardware } = inspect(version, fixture('p55t2p4-cpu'));
    expect(hardware.processor.value).toMatchObject({
      family: { id: 'winchip2' },
      clockHz: 250000000,
      nominalBusHz: 83333333,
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

it('does not replace explicitly occupied controller slots with recovered alternatives', () => {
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
  ).toEqual([undefined, undefined, 'ide_ter', 'ide_qua']);
  expect(r.diagnostics.map(({ code }) => code)).toEqual(
    expect.arrayContaining(['unknown_device_id']),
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
  expect(cfg.int('General', 'flag', 2, '4.2.1')).toMatchObject({
    value: null,
    resolution: 'unknown',
  });
  expect(cfg.int('Video', 'xga', 1, '5.3')).toMatchObject({ value: null, resolution: 'unknown' });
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
  expect(missing.hardware.memory.bytes).toMatchObject({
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

it.each(allReleases)('bundled %s profile bytes match the listed digest and pin', (version) => {
  const bytes = readFileSync(
    new URL(`../src/box86-hardware/profiles/${version}.json`, import.meta.url),
  );
  const matched = loadProfile(version)!;
  expect(matched.profile.upstream).toMatchObject(releases[version]);
  expect(canonicalProfile(matched.profile)).toBe(bytes.toString('utf8'));
  expect(matched.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
});

it.each(allReleases)(
  'accounts for %s catalogued registry rows and decodes declared core devices',
  (version) => {
    const p = loadProfile(version)!.profile;
    for (const [category, section, key] of [
      ['video', 'Video', 'gfxcard'],
      ['sound', 'Sound', 'sndcard'],
      ['network', 'Network', 'net_01_card'],
      ['scsi', 'Storage controllers', 'scsicard_1'],
      ['fdc', 'Storage controllers', 'fdc'],
    ] as const) {
      const devices = p.devices[category]!;
      const audit = p.extraction.registryRows[category]!;
      expect(audit.recognized).toBe(devices.length);
      expect(audit.conditional).toBe(devices.filter((d) => d.conditions).length);
      for (const device of devices) {
        if (device.id === 'internal' || Object.hasOwn(p.videoMigrations, device.id)) continue;
        const output = inspect(
          version,
          `[Machine]\nmachine = ibmpc\n[${section}]\n${key} = ${device.id}\n`,
        ).hardware.devices.find((d) => d.category === category && d.slot === 1);
        expect(output?.device.value?.id, device.id).toBe(device.id);
      }
    }
  },
);

it.each(allReleases)(
  'describes every %s machine, including the PS/1 outside the native test sample',
  (version) => {
    const p = loadProfile(version)!.profile;
    const types = new Set(p.machineTypes.map(({ id }) => id));
    expect(new Set(p.machines.map(({ id }) => id)).size).toBe(p.machines.length);
    for (const machine of p.machines) {
      expect(types.has(machine.family.id), machine.id).toBe(true);
      expect(
        inspect(version, `[Machine]\nmachine = ${machine.id}\n`).hardware.system.value?.id,
        machine.id,
      ).toBe(machine.id);
    }
    const { hardware } = inspect(version, fixture('ps1-2121'));
    expect(hardware.system.value).toMatchObject({
      id: 'ibmps1_2121',
      family: { id: 'MACHINE_TYPE_386SX' },
      integrated: expect.arrayContaining([
        expect.objectContaining({
          category: 'video',
          device: expect.objectContaining({ label: expect.stringMatching(/PS\/1|VGA|SVGA/i) }),
        }),
        expect.objectContaining({
          category: 'storage',
          device: expect.objectContaining({ id: 'ide_isa' }),
        }),
      ]),
    });
    expect(hardware.processor.value).toMatchObject({ clockHz: 16000000, family: { id: 'i386sx' } });
    expect(hardware.firmware.status).toBe('expected');
  },
);

it.each(['6.0', '7.0-beta'] as const)(
  'resolves %s grouped GPU and variant without imposing its memory limit',
  (version) => {
    const video = inspect(version, fixture('grouped-video')).hardware.devices.filter(
      ({ category }) => category === 'video',
    );
    expect(video[0]).toMatchObject({
      device: { value: { id: 's3_trio64_pci' } },
      variant: { id: 'n9_9fx_pci' },
      configuration: {
        parameters: expect.arrayContaining([
          expect.objectContaining({
            key: 'memory',
            value: expect.objectContaining({ value: 4, resolution: 'explicit' }),
          }),
        ]),
      },
      videoMemoryBytes: { value: 4194304 },
    });
    expect(video[1]).toMatchObject({
      requestedId: 'px_trio64_pci',
      device: { value: { id: 's3_trio64_pci' } },
      variant: { id: 'px_trio64_pci' },
    });
  },
);

it('uses the exact beta layout and does not guess a prerelease for stable version text', () => {
  expect(loadProfile('7.0')).toBeUndefined();
  expect(loadProfile('7.0.0')).toBeUndefined();
  const r = inspect('7.0-beta', fixture('beta-media'));
  expect(r.profile).toMatchObject({ source: { prerelease: true, tag: 'v7.0-beta' } });
  expect(
    r.hardware.devices.find((d) => d.category === 'video' && d.slot === 4)?.device.value?.id,
  ).toBe('cga');
  expect(r.hardware.drives).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'hdd',
        slot: 12,
        address: expect.objectContaining({ value: { kind: 'ide', channel: 10, device: 1 } }),
      }),
      expect.objectContaining({
        kind: 'optical',
        slot: 12,
        model: expect.objectContaining({ value: expect.objectContaining({ id: '86bd' }) }),
        dvdSpeedMultiplier: expect.objectContaining({ value: 6 }),
      }),
      expect.objectContaining({
        kind: 'optical',
        slot: 13,
        model: expect.objectContaining({ value: expect.objectContaining({ id: 'philips_cm100' }) }),
      }),
      expect.objectContaining({
        kind: 'removable',
        slot: 12,
        model: expect.objectContaining({
          value: { id: '10', label: expect.stringMatching(/ZIP 750/) },
        }),
        address: expect.objectContaining({ value: { kind: 'parallel', port: 2 } }),
      }),
      expect.objectContaining({
        kind: 'usbFlash',
        slot: 1,
        media: 'referenced',
        writeProtected: true,
      }),
    ]),
  );
  expect(inspect('7.0-beta', '[Machine]\nmachine = ibmps1_2121').hardware.system.value?.id).toBe(
    'ibmps1_2121',
  );
  expect(JSON.stringify(r)).not.toMatch(/sample-(?:disk|flash)/);
});

it('produces deterministic standalone JSON with board, drive and device parameters but no private values', () => {
  const text = `${fixture('ps1-2121')}
[IBM PS/1 model 2121]
bios_language = english_uk

[Network]
net_01_card = ne1k

[NE1000 Compatible #1]
mac = 12:34:56

[Floppy and CD-ROM drives]
fdd_01_turbo = 1
`;
  const result = describe86BoxHardware(text, '7.0-beta');
  const encoded = JSON.stringify(result);
  expect(encoded).toBe(JSON.stringify(describe86BoxHardware(text, '7.0-beta')));
  expect(encoded).not.toContain('12:34:56');
  expect(result).toMatchObject({
    documentVersion: 1,
    level: 'staticallyResolved',
    hardware: {
      firmware: { bios: { value: 'english_uk', resolution: 'explicit' } },
    },
  });
  expect(
    result.hardware?.boardConfiguration?.parameters.find(
      (option) => option.key === 'bios_language',
    ),
  ).toMatchObject({
    label: 'BIOS Language',
    kind: 'CONFIG_BIOS',
    value: { value: 'english_uk', resolution: 'explicit' },
    choices: expect.arrayContaining([{ label: 'English (UK)', value: 'english_uk' }]),
  });
  expect(
    result.hardware?.drives.find((drive) => drive.kind === 'floppy' && drive.slot === 1)
      ?.floppyOptions?.turbo,
  ).toMatchObject({ value: true, resolution: 'explicit' });
  expect(
    result.hardware?.devices
      .find((d) => d.category === 'network' && d.slot === 1)
      ?.configuration?.parameters.find((option) => option.key === 'mac'),
  ).toMatchObject({ redacted: true, value: { value: null, line: expect.any(Number) } });
  result.hardware?.system.value?.cpuPackages.splice(0);
  expect(JSON.stringify(describe86BoxHardware(text, '7.0-beta'))).toBe(encoded);
  expect(describe86BoxHardware(text, '7.0')).toMatchObject({ level: 'declared', hardware: null });
});

const sourceRoot = process.env.BOX86_SOURCE_ROOT;
it.skipIf(!sourceRoot).each(allReleases)(
  'regenerates %s twice from its pinned source with the same exact bytes',
  (version) => {
    const root = new URL(`../src/box86-hardware/profiles/${version}.json`, import.meta.url);
    const checkout = `${sourceRoot}/v${version}`;
    const profile = generateProfile(checkout, version);
    const table = readFileSync(`${checkout}/src/machine/machine_table.c`, 'utf8');
    const ids = [...table.matchAll(/^\s*\.internal_name\s*=\s*"([^"]+)"/gm)].map((m) => m[1]);
    expect(profile.machines.map((m) => m.id)).toEqual(ids);
    const types = table.slice(
      table.indexOf('machine_types[]'),
      table.indexOf('machine_chipsets[]'),
    );
    expect(profile.machineTypes).toEqual(
      [...types.matchAll(/^\s*\{\s*"([^"]+)"\s*,\s*(MACHINE_TYPE_\w+)\s*\}/gm)].map((match) => ({
        id: match[2],
        label: match[1],
      })),
    );
    const declaredRows = [
      ...new Source('machine_table.c', table).code.matchAll(
        /^\s*\{?\s*\.name\s*=\s*("(?:\\.|[^"\\])*")\s*,\s*\.internal_name\s*=\s*"([^"]+)"\s*,\s*\.type\s*=\s*(MACHINE_TYPE_\w+)/gm,
      ),
    ];
    expect(declaredRows).toHaveLength(ids.length);
    expect(profile.machines.map((m) => [m.label, m.id, m.family.id])).toEqual(
      declaredRows.map((match) => [literal(match[1]), match[2], match[3]]),
    );
    const first = canonicalProfile(profile);
    expect(first).toBe(canonicalProfile(generateProfile(`${sourceRoot}/v${version}`, version)));
    expect(first).toBe(readFileSync(root, 'utf8'));
  },
  30000,
);
