import type { Pcx86FirmwareRole, Pcx86Machine } from '@emucat/contracts';

export interface WorkbenchStatus {
  state: string;
  running: boolean;
  busy: boolean;
  aborted: boolean;
  width: number;
  height: number;
  mode: number | null;
  leds: number | null;
  drives: [DriveStatus | null, DriveStatus | null];
}

interface DriveStatus {
  id: string;
  changed: boolean;
  uncertain: boolean;
}

export interface Floppy {
  id: string;
  bytes: ArrayBuffer;
  capacity: 360 | 1200;
  readOnly: true;
}

export type MachineInput = (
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

export interface WorkbenchAdapter {
  initialize(input: MachineInput): Promise<WorkbenchStatus>;
  start(): Promise<WorkbenchStatus>;
  pause(): Promise<WorkbenchStatus>;
  resume(): Promise<WorkbenchStatus>;
  reset(): Promise<WorkbenchStatus>;
  status(): Promise<WorkbenchStatus>;
  keyInput(code: string, down: boolean): Promise<void>;
  releaseAll(): Promise<void>;
  screenshot(): Promise<Blob>;
  exchange(bay: 0 | 1, floppy: Floppy | null): Promise<WorkbenchStatus>;
  captureStable(): Promise<{ busy: true } | { busy: false; image?: ArrayBuffer }>;
  dispose(): void;
}
