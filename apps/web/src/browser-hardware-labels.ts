import type { BrowserCreatorConfiguration } from '@emucat/contracts';

const familyLabels = new Map([
  ['att/6300', 'AT&T 6300'],
  ['att-6300', 'AT&T 6300'],
  ['cdp/mpc1600', 'Columbia MPC 1600'],
  ['compaq/deskpro386', 'COMPAQ DeskPro 386'],
  ['compaq/portable', 'COMPAQ Portable'],
  ['compaq-portable', 'COMPAQ Portable'],
  ['compaq-lte286', 'COMPAQ LTE/286'],
  ['olivetti-m24', 'Olivetti M24'],
  ['ibm/5150', 'IBM PC 5150'],
  ['ibm/5160', 'IBM PC XT 5160'],
  ['ibm/5170', 'IBM PC AT 5170'],
]);

export function hardwareFamilyLabel(family: string, title?: string) {
  return familyLabels.get(family) ?? (title?.trim() || family.toUpperCase().replace(/[/-]/g, ' '));
}

export function qualificationLabel(status: BrowserCreatorConfiguration['qualification'] | null) {
  switch (status) {
    case 'validated':
      return 'Validated';
    case 'experimental':
      return 'Experimental';
    case 'unsupported':
      return 'Unsupported';
    default:
      return 'Unqualified';
  }
}
