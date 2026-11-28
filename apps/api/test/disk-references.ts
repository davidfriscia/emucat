/**
 * The seven real disk images of the M1 acceptance set (decision 0062) and what independent tools read in them: 7-Zip
 * 26.00 (`verify-7z.json` of the feasibility assessment) and libguestfs 1.48 with ntfs-3g. Used by
 * `disk-fixtures.test.ts` and `disk-fixtures-archive.test.ts`; the images themselves are never committed.
 */

export const PATHS: Record<number, string> = {
  1: 'C:/Users/david/emulation/86Box/3ds_v02/3ds.img',
  2: 'C:/Users/david/emulation/86Box/3ds_v02/floppy_1.44mb.img',
  3: 'C:/Users/david/emulation/86Box/486-dos622ita/Microsoft-Programers-Library-v1.3.iso',
  4: 'C:/Users/david/emulation/86Box/486-dos622ita/104mb-dos622ita',
  5: 'C:/Users/david/emulation/86Box/w98se_vs97/w98_hd0.vhd',
  6: 'C:/Users/david/emulation/qemu/qemu-winxp/winxppro_15g.qcow2',
  7: 'C:/Users/david/VirtualBox VMs/Windows 7 x86/Windows 7 x86-disk001.vdi',
};
export const fixturePath = (n: number) => process.env[`EMUCAT_DISK_FIXTURE_${n}`] ?? PATHS[n]!;

/**
 * `[fixture, partition, path, expected]`: an entry count for a directory, the size and SHA-256 for a file (the size is
 * null where the reference recorded only the hash).
 */
export const REFERENCE: Array<
  [number, string, string[], number | { size: number | null; sha256: string }]
> = [
  [1, 'p1', ['DOS'], 123],
  [
    1,
    'p1',
    ['CONFIG.SYS'],
    { size: 191, sha256: '147ab9327ad224dff21752262a77ee25ae59c258d129b31c36516e4bfb25f121' },
  ],
  [
    1,
    'p1',
    ['COMMAND.COM'],
    { size: 54645, sha256: '65fa71b0a34e91feffc31297fb5e24d40767c72fb513e46aaac721bda7836110' },
  ],
  [
    1,
    'p1',
    ['DOS', 'EDIT.COM'],
    { size: 413, sha256: 'e0a0b24fee4037cb050670661c30ad7ecc0ea9483938152fca3d807c443e8a46' },
  ],
  [2, 'whole', [], 1],
  [
    2,
    'whole',
    ['MOUSE.EXE'],
    { size: 4848, sha256: '4899a873e73a072d8faa79f10f29175d25017d79969d9f51739fe1a3a6f63772' },
  ],
  [3, 'whole', [], 9],
  [3, 'whole', ['BOOKS'], 267],
  [4, 'p1', ['DOS'], 171],
  [
    4,
    'p1',
    ['AUTOEXEC.BAT'],
    { size: 220, sha256: '4ace5dd7f4a066a15ecea80db1a4c2477a981662c6d7dc16d72fce779e5a6311' },
  ],
  [
    4,
    'p1',
    ['CONFIG.SYS'],
    { size: 248, sha256: 'ce8a235590c0278047ae662e2164ac6e7d663b8779ddb7df3fe5c371b0bb93db' },
  ],
  [
    4,
    'p1',
    ['DOS', 'QBASIC.EXE'],
    { size: 194663, sha256: 'e8bad02a988a384b9770ac584a2bec166c804d30e5978958b0f306bfd5b8c747' },
  ],
  [5, 'p1', ['WINDOWS'], 248],
  [
    5,
    'p1',
    ['SETUPLOG.TXT'],
    { size: 116008, sha256: '925dfa88293fa75515c959c68fbe1543aaa456de453a3a22849a487cf9f75de8' },
  ],
  [
    5,
    'p1',
    ['WINDOWS', 'WIN.INI'],
    { size: 6582, sha256: '439c42a4d4c859965b8f75f3ad698522bd951fcb624e9c34e403e2c69a39aad2' },
  ],
  [
    5,
    'p1',
    ['WINDOWS', 'EXPLORER.EXE'],
    { size: 180224, sha256: 'e165bb1d23fc9349f9ddc43b686b88337ec473589fcc92c3a2e79141d40a0f56' },
  ],
  [6, 'p1', ['WINDOWS'], 112],
  [
    6,
    'p1',
    ['boot.ini'],
    { size: 211, sha256: '69c6eaa43ec6b89a61e0c6294be8ea88447efa011b3d266de9213e45336d6118' },
  ],
  [
    6,
    'p1',
    ['WINDOWS', 'win.ini'],
    { size: 477, sha256: '1697fc0741b6d2f4e5081f19baec7eb4894741096738a5fd573c965a7b94ce63' },
  ],
  [
    6,
    'p1',
    ['WINDOWS', 'explorer.exe'],
    { size: 1036288, sha256: 'e0bf5d0c87403c0104d362d3ed86a05100016c2563eafde7bf15dc78746a8da9' },
  ],
  [
    6,
    'p1',
    ['WINDOWS', 'Caffè.bmp'],
    { size: 17062, sha256: '53d4299d2eb54d94328f461b02b4a6d37bc6ac1fc27354003e934ba07975436c' },
  ],
  [7, 'p1', [], 5],
  [
    7,
    'p1',
    ['bootmgr'],
    { size: null, sha256: '0769a292114dfe181dc4931159c24cd7adb6a3f3823177e40eb45ee59688ea4a' },
  ],
  [7, 'p2', ['Windows'], 85],
  [
    7,
    'p2',
    ['Windows', 'explorer.exe'],
    { size: 2616320, sha256: '0a8ce026714e03e72c619307bd598add5f9b639cfd91437cb8d9c847bf9f6894' },
  ],
  [
    7,
    'p2',
    ['Windows', 'win.ini'],
    { size: null, sha256: 'd965a439e00fcb32d4f802e96c5e574578dcffa7d38bfc06faf37e6b83f4d076' },
  ],
];
