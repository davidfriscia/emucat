import type {
  WorkbenchNvram,
  BrowserFloppyCapacity,
  AnyConstructionBrowserLaunch,
  Pcx86FirmwareRole,
  Pcx86Machine,
} from '@emucat/contracts';

export type DriveIndex = 0 | 1 | 2 | 3;
export const driveIndices: readonly DriveIndex[] = [0, 1, 2, 3];
export const driveLabels = ['A', 'B', 'C', 'D'] as const;
export type FloppyGeometry =
  AnyConstructionBrowserLaunch['media']['floppy']['slots'][number]['supportedGeometries'][number];
export const geometryBytes = (shape: readonly number[]) =>
  shape.reduce((bytes, part) => bytes * part, 1);

export interface WorkbenchStatus {
  audio?: { state: AudioPlayback };
  optical?: { id: string | null; reading: boolean };
  state: string;
  running: boolean;
  busy: boolean;
  aborted: boolean;
  width: number;
  height: number;
  mode: number | null;
  leds: number | null;
  drives: (DriveStatus | null)[];
  floppyStatus?: { motor: boolean; changed: boolean; uncertain: boolean }[];
  activeDisplay?: string | null;
  mouseActive?: boolean;
}

interface DriveStatus {
  id: string;
  changed: boolean;
  uncertain: boolean;
}

export interface Floppy {
  id: string;
  bytes: ArrayBuffer;
  capacity: BrowserFloppyCapacity;
  chs?: FloppyGeometry;
  readOnly: boolean;
}

export interface FloppyExport {
  id: string;
  bytes: ArrayBuffer;
}

export function verifyFloppyExports(
  rows: readonly FloppyExport[],
  bays: readonly (Floppy | null | undefined)[],
  drives: WorkbenchStatus['drives'],
  exchanging = false,
) {
  const expected = new Map(
    bays.flatMap((medium, index) =>
      medium && !medium.readOnly ? [[medium.id, { medium, status: drives[index] }] as const] : [],
    ),
  );
  const seen = new Set<string>();
  const byteBuffers = new Set<ArrayBuffer>();
  for (const { id, bytes } of rows) {
    const match = expected.get(id);
    if (
      !match ||
      seen.has(id) ||
      byteBuffers.has(bytes) ||
      ('resizable' in bytes && bytes.resizable === true) ||
      bytes.byteLength !== match.medium.bytes.byteLength ||
      (!exchanging && !match.status?.changed)
    )
      throw new Error('The floppy export did not match the authorized writable media.');
    seen.add(id);
    byteBuffers.add(bytes);
  }
  for (const [id, { status }] of expected) {
    if (
      (!exchanging && status?.id !== id) ||
      status?.uncertain ||
      (status?.changed && !seen.has(id))
    )
      throw new Error('Capture did not retain every changed writable floppy.');
  }
}

export type LegacyMachineInput = (
  | {
      bios: ArrayBuffer;
      cga: ArrayBuffer;
      image: ArrayBuffer;
    }
  | {
      machine: Pcx86Machine;
      firmware: Partial<Record<Pcx86FirmwareRole, ArrayBuffer>>;
      disk?: ArrayBuffer;
    }
) & {
  bays: [Floppy | null, Floppy | null];
};
export type ConstructionMachineInput = {
  construction: AnyConstructionBrowserLaunch;
  firmware: ReadonlyMap<string, ArrayBuffer>;
  disk?: ArrayBuffer;
  nvram?: WorkbenchNvram;
  bays: readonly (Floppy | null)[];
};
export type MachineInput = LegacyMachineInput | ConstructionMachineInput;

export type AudioPreference = { muted: boolean; volume: number };
export type AudioPlayback = 'running' | 'blocked' | 'unavailable';
export type OpticalMedium = {
  id: string;
  size: number;
  read(offset: number, length: number, signal: AbortSignal): Promise<ArrayBuffer>;
  onError(error: unknown): void;
};

export interface WorkbenchAdapter {
  start(): Promise<WorkbenchStatus>;
  pause(): Promise<WorkbenchStatus>;
  resume(): Promise<WorkbenchStatus>;
  reset(): Promise<WorkbenchStatus>;
  status(): Promise<WorkbenchStatus>;
  keyInput(code: string, down: boolean): Promise<void>;
  releaseAll(): Promise<void>;
  screenshot(): Promise<Blob>;
  exchange(
    bay: DriveIndex,
    floppy: Floppy | null,
  ): Promise<WorkbenchStatus & { floppyExport?: FloppyExport }>;
  captureStable(): Promise<
    | { busy: true; paused?: WorkbenchStatus; message?: string }
    | {
        busy: false;
        image?: ArrayBuffer;
        floppies?: readonly FloppyExport[];
        nvram?: WorkbenchNvram | null;
        nvramError?: string;
      }
  >;
  selectDisplay?(id: string): Promise<WorkbenchStatus>;
  mouse?(dx: number, dy: number, buttons: number): Promise<void>;
  setAudio?(settings: AudioPreference): Promise<AudioPlayback>;
  mountOptical?(medium: OpticalMedium | null): Promise<WorkbenchStatus>;
  dispose(): void;
  disposeGracefully?(): Promise<void>;
}
