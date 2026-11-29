import { DiskError } from '../errors.js';
import { isQcow2 } from '../formats/qcow2.js';
import { isVdi } from '../formats/vdi.js';
import { probeFilesystem } from '../fs/probe.js';
import { ReadBudget, SliceSource, type ByteSource, type ReadContext } from '../io.js';
import { readPartitions } from '../partitions.js';
import type { DiskPolicy } from '../policy.js';

/**
 * Whether the start of a large deflated file looks like a disk image (decision 0063), before a build reads all of it.
 * Only the first `headProbeBytes` are inflated, from the stream's start. A file that cannot be a disk is refused here,
 * so that asking to explore an arbitrary file never costs a full pass:
 *
 * - QCOW2 and VDI magics, or a dynamic VHD's footer copy at the start: a disk (the format is read in full later).
 * - VHDX and VMDK: refused as unsupported, as the full path would.
 * - Otherwise a raw disk, which needs structure, never just a signature: an optical volume descriptor, a boot sector
 *   with a valid BIOS parameter block, a GPT (its own checks), or an MBR whose entries are well-formed and of which at
 *   least one partition has a known type id or holds a recognized filesystem. A partition table or filesystem that
 *   lies beyond the head is not judged here (the full path judges it once the index is built), so it is not refused.
 *
 * A fixed VHD is raw data with a footer at its end: its head is that of a raw disk.
 */

class BeyondHead extends Error {}

/** The head as a source of the file's full size; a read past what was inflated is "not known here". */
class HeadSource implements ByteSource {
  constructor(
    private readonly head: Buffer,
    readonly sizeBytes: number,
  ) {}

  async read(offset: number, length: number): Promise<Buffer> {
    if (offset < 0 || length < 0 || offset + length > this.sizeBytes) {
      throw new DiskError('disk_malformed', 'A read outside the image');
    }
    if (offset + length > this.head.length) throw new BeyondHead();
    return Buffer.from(this.head.subarray(offset, offset + length));
  }
}

export type HeadVerdict = 'disk' | 'undecided';

/** What, in the head, made it a disk: a few words for a person, never bytes. */
const SCHEME_STRUCTURE: Record<string, string> = {
  optical: 'an optical volume descriptor',
  superfloppy: 'a boot sector with a BIOS parameter block',
  gpt: 'a GPT partition table',
  mbr: 'an MBR partition table',
};

/**
 * The same rules as a hint for Archive Explorer (M3): whether a binary file's first bytes, already read to tell its
 * type, look like a disk image, and which structure says so. Never throws for what the bytes hold: a refusal is the
 * verdict `not-disk` or `unsupported`. Not a classification; exploring the file still decides.
 */
export async function diskHeadHint(
  head: Buffer,
  sizeBytes: number,
  policy: DiskPolicy,
  signal: AbortSignal,
): Promise<{
  verdict: 'disk' | 'undecided' | 'not-disk' | 'unsupported';
  structure: string | null;
}> {
  let structure: string | null = null;
  try {
    const verdict = await judgeHead(head, sizeBytes, policy, signal, (what) => {
      structure = what;
    });
    return { verdict, structure: verdict === 'disk' ? structure : null };
  } catch (error) {
    if (error instanceof DiskError && error.code === 'disk_format_unsupported') {
      return { verdict: 'unsupported', structure: error.message };
    }
    if (error instanceof DiskError) return { verdict: 'not-disk', structure: null };
    throw error;
  }
}

export async function probeDiskHead(
  head: Buffer,
  sizeBytes: number,
  policy: DiskPolicy,
  signal: AbortSignal,
): Promise<HeadVerdict> {
  return judgeHead(head, sizeBytes, policy, signal, () => undefined);
}

async function judgeHead(
  head: Buffer,
  sizeBytes: number,
  policy: DiskPolicy,
  signal: AbortSignal,
  found: (structure: string) => void,
): Promise<HeadVerdict> {
  if (isQcow2(head)) return (found('a QCOW2 header'), 'disk');
  if (isVdi(head)) return (found('a VirtualBox VDI header'), 'disk');
  if (head.toString('latin1', 0, 8) === 'conectix') return (found('a VHD footer copy'), 'disk');
  const magic = head.toString('latin1', 0, 8);
  if (magic === 'vhdxfile') throw new DiskError('disk_format_unsupported', 'VHDX');
  const four = head.toString('latin1', 0, 4);
  if (
    four === 'KDMV' ||
    four === 'COWD' ||
    head.toString('latin1', 0, 21) === '# Disk DescriptorFile'
  ) {
    throw new DiskError('disk_format_unsupported', 'VMDK');
  }
  const file = new HeadSource(head, sizeBytes);
  const context: ReadContext = {
    signal,
    budget: new ReadBudget(policy.index.headProbeBytes * 4, 4096, policy.cache.blockBytes),
  };
  let layout;
  try {
    layout = await readPartitions(file, context, policy);
  } catch (error) {
    if (error instanceof BeyondHead) return 'undecided';
    if (error instanceof DiskError) throw new DiskError('disk_not_recognized', error.code);
    throw error;
  }
  if (layout.scheme === 'none') throw new DiskError('disk_not_recognized', 'No structure');
  found(SCHEME_STRUCTURE[layout.scheme] ?? 'a partition table');
  if (layout.scheme !== 'mbr') return 'disk';
  // As the full path judges it: a known partition type id is structure enough (a Linux disk's filesystem is named,
  // and refused, only once opened).
  if (layout.partitions.some((partition) => !partition.typeLabel.endsWith(' Unknown')))
    return 'disk';
  let undecided = false;
  for (const partition of layout.partitions) {
    try {
      const volume = new SliceSource(
        file,
        partition.startBytes,
        partition.sizeBytes,
        'disk_malformed',
      );
      const found = await probeFilesystem(volume, context);
      if (found.type !== 'unknown') return 'disk';
    } catch (error) {
      if (error instanceof BeyondHead) undecided = true;
      else if (!(error instanceof DiskError)) throw error;
    }
  }
  if (undecided) return 'undecided';
  throw new DiskError('disk_not_recognized', 'An MBR without any known filesystem');
}
