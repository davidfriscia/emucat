import type { NvramCapability } from '@emucat/contracts';

export const nvramCapabilityLabel: Record<NvramCapability, string> = {
  supported: 'Supported',
  'not-supported': 'Not supported by this runtime',
  'not-applicable': 'Not applicable to this machine or launch mode',
  unqualified: 'Applicable, not yet qualified',
  incompatible: 'Incompatible with this configuration',
  unresolved: 'Capability not resolved',
};
