import { DiskError } from '../errors.js';
import { checkRange, type ByteSource } from '../io.js';
import { openQcow2, isQcow2 } from './qcow2.js';
import { formatSize, type OpenContext, type VirtualDisk } from './types.js';
import { isVdi, openVdi } from './vdi.js';
import { isVhdFooter, openVhd } from './vhd.js';

export type { VirtualDisk, OpenContext } from './types.js';

/**
 * Which format a disk image file is, from its bytes only (never its name): a QCOW2 magic or a VDI signature at the
 * start, a VHD footer at the end. VHDX and VMDK are named and refused. Anything else is a raw disk, whose structure
 * (partition table, filesystem, optical volume) is then looked for; a raw file with none is not a disk.
 */
export async function openDisk(file: ByteSource, context: OpenContext): Promise<VirtualDisk> {
  const head = await file.read(0, Math.min(file.sizeBytes, 512), context);
  if (isQcow2(head)) return openQcow2(file, context);
  if (isVdi(head)) return openVdi(file, context);
  if (head.toString('latin1', 0, 8) === 'vhdxfile') {
    throw new DiskError('disk_format_unsupported', 'VHDX');
  }
  if (head.toString('latin1', 0, 4) === 'KDMV' || head.toString('latin1', 0, 4) === 'COWD') {
    throw new DiskError('disk_format_unsupported', 'VMDK');
  }
  if (head.toString('latin1', 0, 21) === '# Disk DescriptorFile') {
    throw new DiskError('disk_format_unsupported', 'VMDK descriptor');
  }
  if (file.sizeBytes >= 512) {
    const tail = await file.read(file.sizeBytes - 512, 512, context);
    if (isVhdFooter(tail)) return openVhd(file, context);
  }
  return raw(file, context);
}

function raw(file: ByteSource, context: OpenContext): VirtualDisk {
  if (file.sizeBytes > context.policy.maxCapacityBytes) {
    throw new DiskError('disk_resource_limit', 'A disk larger than the capacity limit');
  }
  return {
    format: 'raw',
    label: 'Raw disk image',
    facts: [
      { label: 'Format', value: 'Raw (sector by sector)' },
      { label: 'Size', value: formatSize(file.sizeBytes) },
    ],
    warnings: [],
    sizeBytes: file.sizeBytes,
    read(offset, length, readContext) {
      checkRange(file.sizeBytes, offset, length, 'disk_malformed');
      return file.read(offset, length, readContext);
    },
    close: () => undefined,
  };
}
