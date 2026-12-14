import type { ReactNode } from 'react';
import type { LibraryDisk } from './library-media';

type Icon =
  'folder' | 'set' | 'floppy' | 'optical' | 'file' | 'insert' | 'copy' | 'filter' | 'yes' | 'no';

const artwork = {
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
} satisfies Record<Icon, ReactNode>;

export function mediaBrowserIcon(disk: LibraryDisk): Icon {
  if (['iso', 'optical'].includes(disk.format.toLowerCase())) return 'optical';
  return disk.geometry || /^(raw|imd|td0)\b/i.test(disk.format) ? 'floppy' : 'file';
}

export function MediaBrowserIcon({ icon, large = false }: { icon: Icon; large?: boolean }) {
  const size = large ? 64 : 16;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 16 16"
      width={size}
      height={size}
      stroke="#3b3a31"
      className="wb-media-icon"
    >
      {artwork[icon]}
    </svg>
  );
}
