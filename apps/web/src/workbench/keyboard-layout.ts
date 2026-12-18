import type {
  BrowserVmIdentity,
  BrowserWorkbenchLaunch,
  Pcx86GeneratedComponent,
} from '@emucat/contracts';
import us83 from './keyboard-data/layouts/US83.json';
import us84 from './keyboard-data/layouts/US84.json';
import ansi101 from './keyboard-data/layouts/ANSI101.json';
import iso102 from './keyboard-data/layouts/ISO102.json';
import us62 from './keyboard-data/layouts/US62.json';
import english from './keyboard-data/legend-profiles/ISO102-en-US.json';
import italian from './keyboard-data/legend-profiles/ISO102-it-IT.json';
import { workbenchScanBytes } from './pcx86-input';

type Legend = {
  primaryLegend: string;
  secondaryLegend: string | null;
  displayLines: readonly string[];
  alternateLegends?: readonly { modifier: string; legend: string }[];
};
export type KeyboardKey = Partial<Legend> & {
  keyId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  outline: readonly (readonly number[])[];
  legendCenter?: readonly number[];
  shape: string;
  category: string;
  modifierBehavior: string;
  hardwareAvailability: readonly string[];
};
type Layout = {
  keyCount: number;
  keys: readonly KeyboardKey[];
  coordinateSystem: { width: number; height: number };
  indicators: { hardware: readonly string[] };
  commands: readonly { label: string; physicalKeyIds: readonly string[] }[];
  scalingProfiles: Record<KeyboardSize, number>;
  preview: { modelStatus: string };
};
export const keyboardSizes = ['Compact', 'Standard', 'Large'] as const;
export type KeyboardSize = (typeof keyboardSizes)[number];
export const modifierModes = ['Momentary', 'Sticky one-shot', 'Locked'] as const;
export type ModifierMode = (typeof modifierModes)[number];
export const legendProfiles = { 'en-US': english.label, 'it-IT': italian.label } as const;
export type LegendProfile = keyof typeof legendProfiles;
export type KeyboardModel = 'US83' | 'US84' | 'ANSI101' | 'ISO102' | 'US62';
export const keyboardLayouts: Record<KeyboardModel, Layout> = {
  US83: us83,
  US84: us84,
  ANSI101: ansi101,
  ISO102: iso102,
  US62: us62,
};
const engineModels = new Map<string, KeyboardModel>([
  ['us83', 'US83'],
  ['us84', 'US84'],
  ['us101', 'ANSI101'],
  ['iso102', 'ISO102'],
  ['us62', 'US62'],
]);
const legacyModels = {
  'ibm-pc-5150-cga': 'us83',
  'ibm-xt-5160-cga': 'us83',
  'ibm-at-5170-rev3-cga': 'us101',
} as const;

export function resolveKeyboard(configured?: string, effective?: string) {
  const model = configured && engineModels.get(configured.toLowerCase());
  if (!model) return { model: null, reason: 'Unknown or unsupported keyboard model' };
  if (effective && model !== engineModels.get(effective.toLowerCase()))
    return { model, reason: 'Runtime keyboard model mismatch' };
  return { model, reason: model === 'US62' ? 'Unqualified keyboard input' : null };
}

export function workbenchKeyboard(launch: BrowserWorkbenchLaunch) {
  const construction = 'kind' in launch;
  const parts: readonly Pcx86GeneratedComponent[] = construction
    ? launch.definition.components
    : [];
  const configured = construction
    ? parts.find((part) => part.type === 'keyboard')?.model
    : 'machine' in launch
      ? legacyModels[launch.machine]
      : legacyModels[launch.profile];
  // ABI 3 initialization verifies the realized keyboard and the bound definition before Running.
  return { ...resolveKeyboard(configured), configured, construction };
}

export function keyboardInputCode(model: KeyboardModel, position: string) {
  if (model === 'US62') return null;
  if (model === 'ISO102' && position === 'IntlHash') return 'Backslash';
  if ((model === 'US83' || model === 'US84') && position === 'NumpadMultiplyPrintScreen')
    return 'NumpadMultiply';
  return position;
}

export function keyboardAccepts(
  model: KeyboardModel,
  position: string,
  construction: boolean,
  configured?: string,
) {
  const code = keyboardInputCode(model, position);
  return (
    code !== null &&
    workbenchScanBytes(code, true, construction, configured).length > 0 &&
    (code === 'Pause' || workbenchScanBytes(code, false, construction, configured).length > 0)
  );
}

export function keyboardChordCodes(model: KeyboardModel, index: number, protocol: number) {
  const command = keyboardLayouts[model].commands[index];
  if (!command?.physicalKeyIds.length || model === 'US62') return null;
  if (index === 2 && (model === 'ANSI101' || model === 'ISO102')) {
    if (protocol < 2) return null;
    return ['ControlLeft', 'ControlBreak'];
  }
  return command.physicalKeyIds;
}

const dictionaries: Record<LegendProfile, Readonly<Record<string, Legend>>> = {
  'en-US': english.legendsByKeyId,
  'it-IT': italian.legendsByKeyId,
};
export function keyLegend(model: KeyboardModel, key: KeyboardKey, profile: LegendProfile) {
  return model === 'ISO102' ? dictionaries[profile][key.keyId]! : key;
}

export function keyboardDimensions(model: KeyboardModel, size: KeyboardSize) {
  const { coordinateSystem, scalingProfiles } = keyboardLayouts[model];
  const scale = scalingProfiles[size];
  return {
    width: Math.round(coordinateSystem.width * 44 * scale + 24),
    height: Math.round(coordinateSystem.height * 44 * scale + 124),
    scale,
  };
}

export function keyboardPreferenceKey(
  vm: BrowserVmIdentity,
  launch: BrowserWorkbenchLaunch,
  accountId?: string,
) {
  return `emucat.workbench.keyboard.v1:${JSON.stringify([
    launch.storageIdentity?.deploymentId ?? null,
    accountId ?? null,
    launch.storageIdentity?.vmId ?? vm.vmName,
  ])}`;
}

const globalKey = 'emucat.workbench.keyboard.v1';
export function readKeyboardPreferences() {
  const saved = readPreference(globalKey);
  return {
    size: keyboardSizes.find((size) => size === saved?.size) ?? 'Standard',
    mode: modifierModes.find((mode) => mode === saved?.mode) ?? 'Sticky one-shot',
    reflect: saved?.reflect !== false,
  };
}

export function readKeyboardView(key: string) {
  const saved = readPreference(key);
  const { x, y } = saved ?? {};
  return {
    legend: (saved?.legend === 'it-IT' ? 'it-IT' : 'en-US') as LegendProfile,
    point:
      typeof x === 'number' &&
      typeof y === 'number' &&
      [x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 10_000)
        ? { x, y }
        : undefined,
  };
}

function readPreference(key: string): Record<string, unknown> | undefined {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > 512) return;
    const value: unknown = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value))
      return Object.fromEntries(Object.entries(value));
  } catch {
    console.warn('Workbench keyboard preferences could not be read.');
  }
}

export function writeKeyboardPreference(key: string | null, value: object) {
  try {
    localStorage.setItem(key ?? globalKey, JSON.stringify(value));
  } catch {
    console.warn('Workbench keyboard preferences could not be saved.');
  }
}
