import { z } from 'zod';
import { sha256HexSchema } from './version.js';
import type { BrowserVmIdentity } from './catalog.js';
import { API_PREFIX } from './api.js';

export const PCJS_REFERENCE_PROFILE = 'ibm-at-5170-rev3-cga';
export const PCJS_REFERENCE_NAME = 'IBM AT - Reference Machine';
export const PCJS_REFERENCE_HDD = { cylinders: 615, heads: 4, sectors: 17, sectorBytes: 512 };
export const PCJS_REFERENCE_BYTES = { bios: 65_536, cga: 8192, install: 368_640, disk: 21_411_840 };
export const BROWSER_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
export const browserRuntimeUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    (url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        (url.hostname === 'localhost' ||
          url.hostname.endsWith('.localhost') ||
          url.hostname === '127.0.0.1' ||
          url.hostname === '[::1]'))) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    /^\/[a-f0-9]{64}\/runtime\.html$/.test(url.pathname)
  );
});

export const browserAssetSchema = z.enum(['bios', 'cga', 'install', 'disk']);
export type BrowserAsset = z.infer<typeof browserAssetSchema>;
const asset = (role: BrowserAsset) =>
  z.strictObject({ size: z.literal(PCJS_REFERENCE_BYTES[role]), sha256: sha256HexSchema });

export const browserLaunchSchema = z.strictObject({
  profile: z.literal(PCJS_REFERENCE_PROFILE),
  runtime: z.strictObject({
    url: browserRuntimeUrlSchema,
    protocol: z.literal(1),
    adapter: z.literal(1),
  }),
  assets: z.strictObject({
    bios: asset('bios'),
    cga: asset('cga'),
    install: asset('install'),
    disk: asset('disk'),
  }),
});
export type BrowserLaunch = z.infer<typeof browserLaunchSchema>;

export function browserWorkbenchRoute(vm: BrowserVmIdentity): string {
  return `/vms/${vm.emulatorType}/${encodeURIComponent(vm.vmName)}/workbench`;
}

export function browserGalleryPath(id: string, variant: 'full' | 'thumbnail'): string {
  return `${API_PREFIX}/browser/media/${encodeURIComponent(id)}/${variant}`;
}
