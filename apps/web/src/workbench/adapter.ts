import type { ConstructionBrowserLaunch, Pcx86FirmwareRole, Pcx86Machine } from '@emucat/contracts';

export type DriveIndex = 0 | 1 | 2 | 3;
export const driveIndices: readonly DriveIndex[] = [0, 1, 2, 3];
export const driveLabels = ['A', 'B', 'C', 'D'] as const;
export type FloppyGeometry =
  ConstructionBrowserLaunch['media']['floppy']['slots'][number]['supportedGeometries'][number];
export const geometryBytes = (shape: readonly number[]) =>
  shape.reduce((bytes, part) => bytes * part, 1);

export interface WorkbenchStatus {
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
  capacity: 360 | 1200 | 1440;
  chs?: FloppyGeometry;
  readOnly: true;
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
  construction: ConstructionBrowserLaunch;
  firmware: ReadonlyMap<string, ArrayBuffer>;
  disk?: ArrayBuffer;
  bays: readonly (Floppy | null)[];
};
export type MachineInput = LegacyMachineInput | ConstructionMachineInput;

export interface WorkbenchAdapter {
  start(): Promise<WorkbenchStatus>;
  pause(): Promise<WorkbenchStatus>;
  resume(): Promise<WorkbenchStatus>;
  reset(): Promise<WorkbenchStatus>;
  status(): Promise<WorkbenchStatus>;
  keyInput(code: string, down: boolean): Promise<void>;
  releaseAll(): Promise<void>;
  screenshot(): Promise<Blob>;
  exchange(bay: DriveIndex, floppy: Floppy | null): Promise<WorkbenchStatus>;
  captureStable(): Promise<
    | { busy: true; paused?: WorkbenchStatus; message?: string }
    | { busy: false; image?: ArrayBuffer }
  >;
  selectDisplay?(id: string): Promise<WorkbenchStatus>;
  mouse?(dx: number, dy: number, buttons: number): Promise<void>;
  dispose(): void;
  disposeGracefully?(): Promise<void>;
}
