import type { ReactNode } from 'react';
import type { LibraryDisk } from './library-media';

const artwork = {
  display: (
    <>
      <path fill="#bcb9ad" d="M1 1h14v11H1zM6 12h4v2h3v1H3v-1h3z" />
      <path fill="#242b26" d="M3 3h10v7H3z" />
      <path fill="none" stroke="#f2efe3" d="M2.5 11V2.5H14" />
      <path stroke="#72b35d" d="m5 5 2 1.5L5 8m3 0h3" />
    </>
  ),
  control: (
    <>
      <path fill="#bcb9ad" d="M1 2h14v12H1z" />
      <path stroke="#f2efe3" d="M2.5 13V3.5H14" />
      <path fill="#242b26" d="M4 5h8v4H4z" />
      <path stroke="#72b35d" d="M5 7h3m1 0h1" />
      <path stroke="#53534e" d="M4 11.5h2m1 0h2m1 0h2" />
    </>
  ),
  bay: (
    <>
      <path fill="#9798af" d="M1 3h14v10H1z" />
      <path stroke="#f2efe3" d="M2.5 12V4.5H14" />
      <path fill="#242b26" d="M4 6h8v2H4z" />
      <path stroke="#72b35d" d="M4 10.5h2" />
      <path stroke="#53534e" d="M10 10.5h2" />
    </>
  ),
  keyboard: (
    <>
      <path fill="#dfd9c7" d="M2 4h12l1 8H1z" />
      <path stroke="#f2efe3" d="M3 5.5h10" />
      <path stroke="#68665d" d="M4 7.5h1m1 0h1m1 0h1m1 0h2M4 9.5h1m1 0h5m1 0h1" />
    </>
  ),
  storage: (
    <>
      <path fill="#bcb9ad" d="M3 2h10l2 3v9H1V5z" />
      <path fill="#e4e1d6" d="M3 2h10l2 3H1z" />
      <path fill="#777a76" d="M3 7h10v5H3z" />
      <path stroke="#f2efe3" d="M4.5 11V8.5H12" />
      <path stroke="#72b35d" d="M9 10.5h2" />
    </>
  ),
  folder: (
    <>
      <path fill="#d9b866" d="M1 3h6l2 2h6v9H1z" />
      <path stroke="#fff1bc" d="M2 5h5l2 2h5M2 6v7" />
      <path stroke="#856631" d="M2 13h12M14 7v6" />
    </>
  ),
  set: (
    <>
      <path fill="#9798af" d="M2 1h10l2 2v12H2z" />
      <path fill="#f2efe3" d="M4 3h7v4H4zM4 9h8v4H4z" />
      <path stroke="#626476" d="M5 10h6m-6 2h6" />
    </>
  ),
  floppy: (
    <>
      <path fill="#53534e" d="M1 1h13l1 1v13H1z" />
      <path fill="#e9e3ce" d="M3 2h10v5H3z" />
      <path stroke="#a29f91" d="M4 4h8m-8 2h8" />
      <circle cx="8" cy="10" r="2" fill="#e4e1d6" />
      <path stroke="#9d9b8e" d="M8 13v2" />
    </>
  ),
  'floppy-525': (
    <>
      <path fill="#3b3a31" d="M1 1h14v14H1z" />
      <path fill="none" stroke="#53534e" d="M2.5 13.5v-11h11" />
      <path fill="#e9e3ce" stroke="none" d="M4 3h8v2H4z" />
      <circle cx="8" cy="8" r="2" fill="#e4e1d6" stroke="none" />
      <rect x="7" y="11" width="2" height="3" rx="0.5" fill="#e4e1d6" stroke="none" />
    </>
  ),
  'floppy-35': (
    <>
      <path fill="#626476" d="M1 1h12l2 2v12H1z" />
      <path fill="#c6c3b4" d="M3 1h9v6H3z" />
      <path fill="#53534e" stroke="none" d="M8 1h2v5H8z" />
      <path stroke="#f2efe3" d="M4.5 2v4" />
      <path fill="#e9e3ce" d="M3 9h10v5H3z" />
      <path stroke="#a29f91" d="M4.5 11h7" />
    </>
  ),
  optical: (
    <>
      <circle cx="8" cy="8" r="6.5" fill="#d2d0ba" />
      <path fill="none" stroke="#f2efe3" d="m3 5 4 2m3 2 3 2m-5-8v2m0 6v2" />
      <circle cx="8" cy="8" r="1.5" fill="#68665d" />
    </>
  ),
  file: <path fill="#e9e3ce" d="M3 1h6l4 4v10H3zM9 1v4h4M5 8h6m-6 2h6m-6 2h6" />,
  insert: (
    <>
      <path fill="#9798af" d="M1 10h14v5H1z" />
      <path stroke="#e9e3ce" d="M3 12h10" />
      <path fill="#86a4bf" d="M6 1h4v4h3L8 10 3 5h3z" />
    </>
  ),
  copy: (
    <>
      <path fill="#9798af" d="M5 1h9v12H5z" />
      <path fill="#f2efe3" d="M2 4h6l3 3v8H2zM8 4v3h3M4 9h5m-5 2h5m-5 2h5" />
    </>
  ),
  filter: <path fill="#9798af" d="M1 2h14v2L10 9v4l-4 2V9L1 4z" />,
  yes: <path fill="#72b35d" d="M1 8l3-3 3 3 5-6 3 2-8 10z" />,
  no: <path fill="#929084" d="M3 6h10v4H3z" />,
} satisfies Record<string, ReactNode>;

export type WorkbenchIconName = keyof typeof artwork;
type FloppyIcon = Extract<WorkbenchIconName, `floppy-${string}`>;

// Standard RAW shapes for artwork only, including capacities the Workbench cannot mount.
const standardFloppyArt = new Map<number, [FloppyIcon, number, number, number]>([
  [160, ['floppy-525', 40, 1, 8]],
  [180, ['floppy-525', 40, 1, 9]],
  [320, ['floppy-525', 40, 2, 8]],
  [360, ['floppy-525', 40, 2, 9]],
  [1200, ['floppy-525', 80, 2, 15]],
  [720, ['floppy-35', 80, 2, 9]],
  [1440, ['floppy-35', 80, 2, 18]],
  [1680, ['floppy-35', 80, 2, 21]],
  [2880, ['floppy-35', 80, 2, 36]],
]);

export function mediaBrowserIcon({ format, size, chs, geometry }: LibraryDisk): WorkbenchIconName {
  const kind = format.toLowerCase();
  if (kind === 'iso' || kind === 'optical') return 'optical';
  if (/^raw\b/.test(kind) && chs) {
    const shape = standardFloppyArt.get(size / 1024);
    if (shape) {
      const [icon, cylinders, heads, sectors] = shape;
      if (chs[0] === cylinders && chs[1] === heads && chs[2] === sectors && chs[3] === 512)
        return icon;
    }
  }
  return geometry || /^(raw|imd|td0)\b/.test(kind) ? 'floppy' : 'file';
}

export function WorkbenchIcon({
  icon,
  large = false,
}: {
  icon: WorkbenchIconName;
  large?: boolean;
}) {
  const size = large ? 64 : 16;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      stroke="#3b3a31"
      className="wb-icon"
      data-icon={icon}
    >
      {artwork[icon]}
    </svg>
  );
}
