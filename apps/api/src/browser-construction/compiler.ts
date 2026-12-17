import {
  canonicalPcx86Json,
  PCX86_CONSTRUCTION_SCHEMA,
  PCX86_ENGINE_REVISION,
  pcx86Dip,
  pcx86DipMonitor,
  pcx86DiskGeometry,
  pcx86FloppySwitches,
  pcx86FontRoutes,
  pcx86KeyboardModels,
  pcx86RequiredCapabilities,
  pcx86SwitchMemory,
  pcx86XmlPath,
  validatePcx86Construction,
} from '@emucat/contracts';
import type {
  Pcx86Component,
  Pcx86ConstructionBody,
  Pcx86ConstructionDefinition,
  Pcx86ConstructionDiagnostic,
  Pcx86ExcludedDirective,
  Pcx86FirmwareBinding,
} from '@emucat/contracts';
import JSON5 from 'json5';
import { z } from 'zod';
import { sha256, SourceFailure, sourceRevision } from './source.js';
import type { Pcx86Source } from './source.js';
import { resolvePcx86Xml, sourceReference } from './xml.js';
import type { XmlNode } from './xml.js';

export const PCX86_COMPILER_VERSION = '1.0.0';
const presentation = new Set([
  'name',
  'menu',
  'title',
  'control',
  'panel',
  'heading',
  'intro',
  'comment',
]);
const presentationAttributes = new Set([
  'pos',
  'padding',
  'padLeft',
  'padRight',
  'padTop',
  'padBottom',
  'width',
  'style',
  'comment',
  'border',
  'background',
  'float',
  'touchScreen',
  'autoLock',
  'fontColor',
  'flicker',
]);
const hardwareAttributes: Record<string, readonly string[]> = {
  machine: ['id', 'type', 'debugger', 'uncompiled', 'state', 'autoType'],
  computer: ['id', 'name', 'buswidth'],
  cpu: ['id', 'model', 'cycles', 'autoStart', 'autostart'],
  chipset: ['id', 'model', 'sw1', 'sw2', 'monitor', 'floppies', 'sound'],
  ram: ['id', 'addr', 'size', 'test'],
  rom: ['id', 'addr', 'size', 'alias', 'file', 'notify'],
  video: ['id', 'model', 'screenWidth', 'screenHeight', 'memory', 'switches', 'irq', 'fontROM'],
  keyboard: ['id', 'model'],
  fdc: ['id', 'autoMount', 'automount', 'diskettes', 'server', 'sortBy'],
  hdc: ['id', 'type', 'drives', 'discs'],
  soundblaster: ['id', 'model', 'port', 'irq', 'dma'],
  serial: ['id', 'adapter', 'binding', 'tabsize', 'charbol'],
  parallel: ['id', 'adapter', 'binding'],
  mouse: ['id', 'serial'],
};
const sourceId = z
  .string()
  .max(39)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/);
const cpuModels = [8088, 8086, 80188, 80286, 80386] as const;
const chipsetModels = [
  '4860',
  '5150',
  '5160',
  '5170',
  'att6300',
  'deskpro386',
  'mpc1600',
  'z150',
] as const;
const videoModels = ['mda', 'cga', 'ega', 'vga', 'vdu'] as const;
const monitorModels = ['none', 'tv', 'color', 'mono', 'ega', 'vga'] as const;
const floppySizes = [360, 1200, 1440] as const;
const firmwareFormats = ['json5', 'json', 'bin', 'rom'] as const;
const romRoles: Record<string, Extract<Pcx86Component, { type: 'rom' }>['role']> = {
  romBIOS: 'bios',
  romBASIC: 'basic',
  romHDC: 'disk-option',
  romEGA: 'video-option',
  romVGA: 'video-option',
};
const characterLayout = new Map([
  ['/machines/pcx86/ibm/video/cga/IBM-CGA.json5', 'ibm-cga-mda-8k'],
  ['/machines/pcx86/ibm/video/mda/IBM-MDA.json5', 'ibm-cga-mda-8k'],
  ['/machines/pcx86/cdp/video/cga/MPC_VID-1.0.json5', 'cga-2k'],
] as const);
const diskDrive = z.strictObject({
  name: z.string().max(160).optional(),
  type: z.number().int().min(0).max(47),
  path: z.string().max(256).optional(),
});
const demoFloppy = z.union([
  z.string().max(160),
  z.strictObject({ name: z.string().max(160).optional(), path: z.string().max(256).optional() }),
]);
const demoMount = z.strictObject({
  A: demoFloppy.optional(),
  B: demoFloppy.optional(),
  C: demoFloppy.optional(),
  D: demoFloppy.optional(),
});
type Base = { id: string; sourcePath: string };
type ProjectionStatus =
  | 'fully-projected'
  | 'partially-projected'
  | 'unresolved-source'
  | 'unsupported-source-construct'
  | 'missing-required-parameter'
  | 'unsupported-component'
  | 'ambiguous-semantics'
  | 'semantic-validation-failed';
export type ProjectionIssue = Omit<Pcx86ConstructionDiagnostic, 'category'> & {
  category: Pcx86ConstructionDiagnostic['category'] | 'source' | 'projection';
};
export interface Pcx86Projection {
  root: string;
  status: ProjectionStatus;
  parsing: 'passed' | 'failed';
  referenceResolution: 'passed' | 'failed' | 'not-run';
  structuralProjection: 'passed' | 'partial' | 'not-run';
  semanticValidation: 'passed' | 'failed' | 'not-run';
  runtimeCapabilities: 'not-evaluated';
  runtimeInitialization: 'not-run';
  executionQualification: 'not-run';
  componentTypes: Pcx86Component['type'][];
  closure?: Pcx86ConstructionBody['source']['closure'];
  excluded?: Pcx86ConstructionBody['excluded'];
  issues: ProjectionIssue[];
  definition?: Pcx86ConstructionDefinition;
}

class ProjectionFailure extends SourceFailure {}
function fail(node: XmlNode, code: string, message: string): never {
  throw new ProjectionFailure(code, message, node.path);
}
function required(node: XmlNode, attr: string): string {
  return node.attrs[attr] || fail(node, 'missing_parameter', `Required ${attr} is absent.`);
}
function number(node: XmlNode, raw: string): number {
  if (!/^(?:0[xX][0-9a-fA-F]{1,8}|0|[1-9][0-9]{0,9})$/.test(raw) || Number(raw) > 0xffffffff)
    return fail(node, 'unsupported_expression', 'Expected a bounded integer literal.');
  return Number(raw);
}
function numericList(node: XmlNode, raw: string, maximum: number): number[] {
  if (
    !/^\[\s*(?:0[xX][0-9a-fA-F]{1,8}|[0-9]{1,10})(?:\s*,\s*(?:0[xX][0-9a-fA-F]{1,8}|[0-9]{1,10}))*\s*\]$/.test(
      raw,
    )
  )
    return fail(node, 'unsupported_expression', 'Expected an array of integer literals.');
  const parts = raw.slice(1, -1).split(',');
  if (parts.length > maximum)
    return fail(node, 'unsupported_expression', 'Too many array elements.');
  return parts.map((part) => number(node, part.trim()));
}
function known<T extends string | number>(
  node: XmlNode,
  value: string | number,
  choices: readonly T[],
): T {
  return (
    choices.find((candidate) => candidate === value) ??
    fail(node, 'unsupported_parameter', 'Parameter is not in the reviewed PCx86 set.')
  );
}

function checkDemoMount(node: XmlNode, value: string) {
  if (value.length > 2048 || (value.match(/[{}[\]]/g)?.length ?? 0) > 10)
    return fail(
      node,
      'unsupported_expression',
      'Demo floppy mount exceeds the reviewed data shape.',
    );
  let parsed: unknown;
  try {
    parsed = JSON5.parse(value);
  } catch {
    return fail(node, 'unsupported_expression', 'Demo floppy mount is not inert JSON5 data.');
  }
  if (!demoMount.safeParse(parsed).success)
    fail(node, 'unsupported_expression', 'Demo floppy mount contains unreviewed fields or values.');
}

function sourceFailureStatus(code: string): ProjectionStatus {
  if (
    [
      'missing_reference',
      'source_object_unavailable',
      'source_digest_mismatch',
      'missing_firmware',
    ].includes(code)
  )
    return 'unresolved-source';
  if (code === 'unsupported_component') return 'unsupported-component';
  if (code === 'missing_parameter') return 'missing-required-parameter';
  if (['ambiguous_reference', 'ambiguous_switch_memory', 'ambiguous_topology'].includes(code))
    return 'ambiguous-semantics';
  return 'unsupported-source-construct';
}

export function compilePcx86Definition(
  source: Pcx86Source,
  root: string,
  compiler: string,
): Pcx86Projection {
  sourceRevision(source.revision);
  if (!pcx86XmlPath.safeParse(root).success)
    throw new SourceFailure(
      'invalid_source_path',
      'Root must be an exact PCx86 XML repository path.',
    );
  if (compiler !== PCX86_COMPILER_VERSION)
    throw new SourceFailure('compiler_version', 'The requested compiler version is unsupported.');
  const report: Pcx86Projection = {
    root,
    status: 'unsupported-source-construct',
    parsing: 'failed',
    referenceResolution: 'not-run',
    structuralProjection: 'not-run',
    semanticValidation: 'not-run',
    runtimeCapabilities: 'not-evaluated',
    runtimeInitialization: 'not-run',
    executionQualification: 'not-run',
    issues: [],
    componentTypes: [],
  };
  let resolved: ReturnType<typeof resolvePcx86Xml>;
  try {
    resolved = resolvePcx86Xml(source, root, () => {
      report.parsing = 'passed';
      report.referenceResolution = 'failed';
    });
  } catch (error) {
    if (!(error instanceof SourceFailure)) throw error;
    report.status = sourceFailureStatus(error.code);
    report.issues.push({
      category: 'source',
      code: error.code,
      sourcePath: error.sourcePath,
      message: error.message,
    });
    return report;
  }
  report.referenceResolution = 'passed';
  report.closure = resolved.closure;
  report.excluded = resolved.excluded;
  const { node, exclude, excluded, overrides } = resolved;
  const components: Pcx86Component[] = [];
  const firmware: Pcx86FirmwareBinding[] = [];
  const defaults: Pcx86ConstructionBody['defaults'] = [];
  const remember = (
    part: Base,
    field: string,
    kind: 'engine-default' | 'engine-derived' = 'engine-default',
  ) => defaults.push({ component: part.id, field, kind });
  const ignore = (part: XmlNode, directive: Pcx86ExcludedDirective) =>
    exclude(part.path, directive);
  function issue(error: unknown, part: XmlNode) {
    if (!(error instanceof SourceFailure)) throw error;
    const id = sourceId.safeParse(part.attrs.id);
    if (report.issues.length < 64)
      report.issues.push({
        category: 'projection',
        code: error.code,
        message: error.message,
        component: id.success ? id.data : undefined,
        sourcePath: error.sourcePath ?? part.path,
      });
  }
  function base(part: XmlNode, generated?: string): Base {
    const id = sourceId.safeParse(part.attrs.id ?? generated);
    if (!id.success)
      return fail(part, 'missing_parameter', 'A stable local component ID is required.');
    return { id: id.data, sourcePath: part.path };
  }
  function asset(
    part: XmlNode,
    input: string,
    consumer: Base,
    role: Pcx86FirmwareBinding['role'],
  ): string {
    const sourcePath = sourceReference(input, 'asset', part.path);
    const format = known(part, sourcePath.split('.').at(-1) ?? '', firmwareFormats);
    const id = `fw-${consumer.id}`;
    const metadata = source.assetMetadata(sourcePath);
    firmware.push({
      id,
      consumer: consumer.id,
      role,
      format,
      sourcePath,
      required: true,
      ...metadata,
    });
    if (!metadata && report.issues.length < 64) {
      report.issues.push({
        category: 'source',
        code: 'missing_firmware',
        component: consumer.id,
        sourcePath,
        message: 'Required firmware source path is absent; no substitute was used.',
      });
    }
    return id;
  }
  function checkPresentation(part: XmlNode) {
    const safeTags = new Set([...presentation, 'em', 'br', 'disk', 'debugger']);
    if (!safeTags.has(part.tag) || Object.keys(part.attrs).some((key) => /^on/i.test(key)))
      fail(
        part,
        'unsafe_directive',
        'Unreviewed markup or executable directive in a presentation element.',
      );
    for (const child of part.children) checkPresentation(child);
  }
  function check(part: XmlNode) {
    const allowed = Object.hasOwn(hardwareAttributes, part.tag)
      ? hardwareAttributes[part.tag]
      : undefined;
    if (!allowed)
      return fail(
        part,
        part.tag === 'script' || part.tag === 'html' ? 'unsafe_directive' : 'unsupported_component',
        'Source element is not an admitted hardware component.',
      );
    if (part.text) fail(part, 'unsupported_content', 'Unexpected text in a hardware declaration.');
    for (const name of Object.keys(part.attrs)) {
      if (presentationAttributes.has(name)) ignore(part, 'presentation');
      else if (!allowed.includes(name))
        fail(
          part,
          'unsupported_attribute',
          'Hardware declaration contains an unreviewed attribute.',
        );
    }
    if (part.tag !== 'machine') {
      for (const child of part.children) {
        if (child.tag === 'rom' && part.tag === 'video') continue;
        if (!presentation.has(child.tag))
          fail(child, 'unsupported_component', 'Unreviewed child of a hardware declaration.');
        checkPresentation(child);
        ignore(child, 'presentation');
      }
    }
  }
  function projectChipset(part: XmlNode): Extract<Pcx86Component, { type: 'chipset' }> {
    const identity = base(part);
    const model = known(part, required(part, 'model'), chipsetModels);
    const { sw1, sw2 } = part.attrs;
    if ([sw1, sw2].some((bits) => bits !== undefined && !/^[01]{8}$/.test(bits)))
      fail(
        part,
        'unsupported_expression',
        'Chipset switch strings must contain eight literal bits.',
      );
    if (sw1 && (part.attrs.floppies || part.attrs.monitor))
      fail(
        part,
        'ambiguous_topology',
        'Explicit DIP switches suppress these chipset options in PCx86 2.30.',
      );
    const monitorSwitches = model === 'att6300' ? sw2 : sw1;
    if (model === 'att6300' && !monitorSwitches)
      fail(part, 'ambiguous_topology', 'AT&T topology requires the second DIP bank.');
    const monitor = monitorSwitches
      ? pcx86DipMonitor(monitorSwitches)
      : part.attrs.monitor === 'cga'
        ? 'color'
        : known(
            part,
            part.attrs.monitor ?? (['5170', 'deskpro386'].includes(model) ? 'ega' : 'mono'),
            monitorModels,
          );
    if (monitorSwitches || part.attrs.monitor === 'cga')
      remember(identity, 'monitor', 'engine-derived');
    else if (!part.attrs.monitor) remember(identity, 'monitor');
    const sound = part.attrs.sound;
    if (sound !== undefined && !['true', 'false', '0', '1'].includes(sound))
      fail(part, 'unsupported_expression', 'Speaker enablement must be a reviewed literal.');
    if (sound === undefined) remember(identity, 'speaker');
    return {
      ...identity,
      type: 'chipset',
      model,
      sw1,
      sw2,
      monitor,
      speaker: sound !== 'false' && sound !== '0',
    };
  }
  function projectRom(part: XmlNode, video?: Base): Extract<Pcx86Component, { type: 'rom' }> {
    check(part);
    const identity = base(part);
    const { id } = identity;
    const role = Object.hasOwn(romRoles, id)
      ? romRoles[id]!
      : fail(part, 'unsupported_parameter', 'Unreviewed ROM role.');
    const address = number(part, required(part, 'addr'));
    const length = number(part, required(part, 'size'));
    const alias = part.attrs.alias;
    const aliases =
      alias === undefined
        ? []
        : alias.startsWith('[')
          ? numericList(part, alias, 8)
          : [number(part, alias)];
    const rawNotify = part.attrs.notify;
    let notify: Extract<Pcx86Component, { type: 'rom' }>['notify'];
    if (rawNotify !== undefined) {
      const match = /^(video(?:EGA|VGA))(\[.*\])?$/.exec(rawNotify);
      if (!match || !video || match[1] !== video.id)
        fail(
          part,
          'unsupported_expression',
          'ROM notification is not a reviewed local video route.',
        );
      if (!match[2]) remember(identity, 'notify');
      notify = {
        video: video.id,
        offsets: match[2]
          ? numericList(part, match[2], 3)
          : [...pcx86FontRoutes[match[1] === 'videoEGA' ? 'ega' : 'vga'].offsets],
      };
    }
    return {
      ...identity,
      type: 'rom',
      role,
      address,
      length,
      aliases,
      notify,
      firmware: asset(part, required(part, 'file'), identity, role),
    };
  }
  function projectVideo(
    part: XmlNode,
    chipset: Extract<Pcx86Component, { type: 'chipset' }> | undefined,
  ) {
    const identity = base(part);
    const model = part.attrs.model
      ? known(part, part.attrs.model, videoModels)
      : chipset
        ? chipset.monitor === 'mono'
          ? 'mda'
          : 'cga'
        : fail(
            part,
            'missing_parameter',
            'Video model requires a resolved chipset monitor or explicit model.',
          );
    if (!part.attrs.model) remember(identity, 'model', 'engine-derived');
    const memoryBytes = part.attrs.memory
      ? number(part, part.attrs.memory)
      : {
          mda: 4096,
          cga: 16384,
          ega: 65536,
          vga: 262144,
          vdu: chipset?.monitor === 'mono' ? 4096 : 16384,
        }[model];
    if (!part.attrs.memory) remember(identity, 'memoryBytes');
    const nestedRoms = part.children.filter((child) => child.tag === 'rom');
    let font: Extract<Pcx86Component, { type: 'video' }>['font'];
    let rom: ReturnType<typeof projectRom> | undefined;
    if (part.attrs.fontROM && !nestedRoms.length) {
      const layout = [...characterLayout].find(
        ([reference]) => reference === part.attrs.fontROM,
      )?.[1];
      if (!layout)
        fail(part, 'unsupported_parameter', 'Character ROM has no reviewed font layout.');
      remember(identity, 'font', 'engine-derived');
      font = {
        kind: 'asset',
        layout,
        firmware: asset(part, part.attrs.fontROM, identity, 'video-font'),
      };
    } else if (!part.attrs.fontROM && nestedRoms.length === 1) {
      rom = projectRom(nestedRoms[0]!, identity);
      font = { kind: 'option-rom', rom: rom.id };
    } else
      return fail(
        part,
        'ambiguous_topology',
        'Video needs one explicit asset or option-ROM font route.',
      );
    const { switches } = part.attrs;
    const advanced = model === 'ega' || model === 'vga';
    const irq =
      part.attrs.irq === '-1'
        ? null
        : part.attrs.irq
          ? number(part, part.attrs.irq)
          : advanced
            ? 2
            : undefined;
    if (advanced && !part.attrs.irq) remember(identity, 'irq');
    if (model === 'ega' && !switches) remember(identity, 'switches');
    components.push({
      ...identity,
      type: 'video',
      model,
      memoryBytes,
      screenWidth: number(part, required(part, 'screenWidth')),
      screenHeight: number(part, required(part, 'screenHeight')),
      switches: switches ?? (model === 'ega' ? '0110' : undefined),
      irq,
      font,
    });
    if (rom) components.push(rom);
  }
  function projectStorageController(
    part: XmlNode,
    chipset: ReturnType<typeof projectChipset> | undefined,
  ): Pcx86Component {
    const identity = base(part);
    const raw = part.attrs.drives ?? '[]';
    // Reviewed flat data only: two small objects; no comments, nested values or expressions.
    if (!/^\[\s*(?:\{[^{}[\]]{0,512}\}(?:\s*,\s*\{[^{}[\]]{0,512}\})?)?\s*\]$/.test(raw))
      return fail(
        part,
        'unsupported_expression',
        'Drive declarations must be a bounded flat data array.',
      );
    let value: unknown;
    try {
      value = JSON5.parse(raw);
    } catch {
      return fail(part, 'unsupported_expression', 'Drive declaration is not inert JSON5 data.');
    }
    const drives = z.array(diskDrive).max(2).safeParse(value);
    if (!drives.success)
      return fail(
        part,
        'unsupported_expression',
        'Drive records have unreviewed fields or values.',
      );
    if (drives.data.some((drive) => drive.path !== undefined)) ignore(part, 'demo-mount');
    if (part.attrs.discs) ignore(part, 'external-library');
    if (part.attrs.type === 'ATAPI' || part.attrs.type === 'ATAPI2') {
      if (drives.data.length !== 1 || drives.data[0]?.type !== 0)
        fail(part, 'unsupported_optical_drive', 'Expected one type-0 ATAPI CD-ROM drive.');
      return {
        ...identity,
        type: 'atapi',
        interface: 'secondary-pio',
        drive: { index: 0, model: 'pcx86-cdrom', empty: 'no-medium' },
      };
    }
    const model = known(part, part.attrs.type ?? 'XT', ['XT', 'AT'] as const);
    if (!part.attrs.type) remember(identity, 'model');
    if (!chipset)
      return fail(part, 'missing_parameter', 'Hard disk table requires a resolved chipset.');
    const table = model === 'XT' ? 'XT' : chipset.model === 'deskpro386' ? 'COMPAQ' : 'AT';
    remember(identity, 'table', 'engine-derived');
    return {
      ...identity,
      type: 'hdc',
      model,
      table,
      interface: model === 'XT' ? 'xt-dma' : 'at-pio',
      slots: [0, 1].map((index) => {
        const drive = drives.data[index];
        const chs = drive && pcx86DiskGeometry(table, drive.type);
        if (drive && !chs)
          fail(part, 'unsupported_disk_type', 'Disk type is not in the reviewed controller table.');
        return {
          index,
          empty: 'no-medium',
          selection: 'vm-specific',
          constraint: drive && chs ? { type: drive.type, chs } : null,
        };
      }),
    };
  }
  try {
    if (node.tag !== 'machine' || node.attrs.type !== 'pcx86')
      fail(node, 'unsupported_root', 'Expected an explicit PCx86 machine root.');
    check(node);
    if (node.attrs.debugger) ignore(node, 'debugger');
    if (node.attrs.uncompiled) ignore(node, 'presentation');
    if (node.attrs.state) {
      ignore(node, 'demo-state');
      fail(
        node,
        'ambiguous_topology',
        'Machine state can change initialized hardware and is not projected.',
      );
    }
    if (node.attrs.autoType) ignore(node, 'page-typing');
  } catch (error) {
    issue(error, node);
  }
  let chipset: ReturnType<typeof projectChipset> | undefined;
  const chipsetNode = node.children.find((part) => part.tag === 'chipset');
  if (chipsetNode) {
    try {
      check(chipsetNode);
      chipset = projectChipset(chipsetNode);
    } catch (error) {
      issue(error, chipsetNode);
    }
  }
  for (const part of node.children) {
    try {
      if (presentation.has(part.tag) || part.tag === 'debugger') {
        checkPresentation(part);
        ignore(part, part.tag === 'debugger' ? 'debugger' : 'presentation');
        continue;
      }
      if (
        part.tag === 'script' &&
        part.attrs.src === '/assets/js/xslt-polyfill.min.js' &&
        part.attrs.xmlns === 'http://www.w3.org/1999/xhtml' &&
        Object.keys(part.attrs).length === 2 &&
        !part.text &&
        !part.children.length
      ) {
        ignore(part, 'site-polyfill');
        continue;
      }
      if (part.tag === 'chipset' && part === chipsetNode) {
        if (chipset) components.push(chipset);
        continue;
      }
      check(part);
      const identity = base(part, part.tag === 'mouse' ? 'mouse' : undefined);
      switch (part.tag) {
        case 'computer': {
          const addressBits = known(
            part,
            part.attrs.buswidth ? number(part, part.attrs.buswidth) : 20,
            [20, 24, 32] as const,
          );
          if (!part.attrs.buswidth) remember(identity, 'addressBits');
          components.push({ ...identity, type: 'bus', addressBits });
          break;
        }
        case 'cpu': {
          const model = known(part, number(part, required(part, 'model')), cpuModels);
          const hz = part.attrs.cycles
            ? number(part, part.attrs.cycles)
            : model === 80386
              ? 16_000_000
              : model === 80286
                ? 6_000_000
                : 4_772_727;
          if (!part.attrs.cycles) remember(identity, 'hz');
          if (part.attrs.autoStart || part.attrs.autostart) ignore(part, 'startup');
          components.push({ ...identity, type: 'cpu', model, hz });
          break;
        }
        case 'chipset':
          components.push(projectChipset(part));
          break;
        case 'ram': {
          const address = number(part, required(part, 'addr'));
          const rawSize = part.attrs.size;
          const fixed = rawSize === undefined ? 0 : number(part, rawSize);
          const role =
            identity.id === 'ramCPQ'
              ? 'compaq-high'
              : address === 0
                ? 'conventional'
                : address < 0x100000
                  ? 'sparse'
                  : 'extended';
          const length =
            fixed || (chipset && role === 'conventional' && pcx86SwitchMemory(chipset));
          if (!length)
            fail(
              part,
              'ambiguous_switch_memory',
              'RAM length is neither explicit nor derivable from reviewed switches.',
            );
          if (!fixed) remember(identity, 'length', 'engine-derived');
          const test = part.attrs.test;
          if (test !== undefined && test !== 'true' && test !== 'false')
            fail(part, 'unsupported_expression', 'RAM test flag must be literal.');
          if (test === undefined) remember(identity, 'biosTest');
          components.push({
            ...identity,
            type: 'ram',
            role,
            address,
            length,
            allocation: fixed ? 'fixed' : 'chipset-switches',
            biosTest: test !== 'false',
          });
          break;
        }
        case 'rom':
          components.push(projectRom(part));
          break;
        case 'video':
          projectVideo(part, chipset);
          break;
        case 'keyboard':
          components.push({
            ...identity,
            type: 'keyboard',
            model: known(part, required(part, 'model'), pcx86KeyboardModels),
          });
          break;
        case 'fdc': {
          if (!chipset || !chipsetNode)
            fail(part, 'missing_parameter', 'Floppy topology requires a resolved chipset.');
          const explicit = chipsetNode.attrs.floppies;
          const floppySwitches = pcx86FloppySwitches(chipset);
          const capacities = floppySwitches
            ? Array<number>(1 + (pcx86Dip(floppySwitches) >> 6)).fill(360)
            : explicit
              ? numericList(chipsetNode, explicit, 4)
              : [360, 360];
          for (const raw of [part.attrs.autoMount, part.attrs.automount]) {
            if (raw) {
              checkDemoMount(part, raw);
              ignore(part, 'demo-mount');
            }
          }
          if (part.attrs.diskettes || part.attrs.server) ignore(part, 'external-library');
          if (!explicit)
            remember(identity, 'slots', floppySwitches ? 'engine-derived' : 'engine-default');
          components.push({
            ...identity,
            type: 'fdc',
            model: 'pcx86-fdc',
            slots: capacities.map((capacity, index) => ({
              id: ['A', 'B', 'C', 'D'][index] as 'A' | 'B' | 'C' | 'D',
              capacityKiB: known(part, capacity, floppySizes),
              empty: 'no-medium',
            })),
          });
          break;
        }
        case 'hdc':
          components.push(projectStorageController(part, chipset));
          break;
        case 'soundblaster':
          components.push({
            ...identity,
            type: 'soundblaster',
            model: known(part, required(part, 'model'), ['sb2'] as const),
            port: known(part, number(part, required(part, 'port')), [0x220] as const),
            irq: known(part, number(part, required(part, 'irq')), [7] as const),
            dma: known(part, number(part, required(part, 'dma')), [1] as const),
          });
          break;
        case 'serial':
        case 'parallel':
          if (part.attrs.binding && part.attrs.binding !== 'print')
            fail(part, 'unsafe_directive', 'Unreviewed peripheral binding.');
          if (part.attrs.binding) ignore(part, 'external-binding');
          components.push({
            ...identity,
            type: part.tag,
            adapter: number(part, required(part, 'adapter')),
          });
          break;
        case 'mouse':
          components.push({ ...identity, type: 'mouse', serial: required(part, 'serial') });
          break;
      }
    } catch (error) {
      issue(error, part);
    }
  }
  report.componentTypes = components.map((part) => part.type);
  const problem = report.issues.find((entry) => entry.category !== 'source');
  if (problem) {
    report.structuralProjection = 'partial';
    report.status = sourceFailureStatus(problem.code);
    return report;
  }
  const body: Pcx86ConstructionBody = {
    schema: PCX86_CONSTRUCTION_SCHEMA,
    version: 1,
    engine: { id: 'pcx86', version: '2.30', revision: PCX86_ENGINE_REVISION },
    source: {
      repository: 'davidfriscia/pcjs',
      revision: source.revision,
      root,
      compiler,
      closure: resolved.closure,
    },
    components,
    firmware,
    capabilities: pcx86RequiredCapabilities(components),
    defaults,
    overrides,
    excluded,
  };
  // Validate typed shape and topology independently of any asset existence or release support.
  const result = validatePcx86Construction({ ...body, digest: '0'.repeat(64) });
  if (!result.ok) {
    report.structuralProjection = result.errors.some(({ category }) => category === 'structure')
      ? 'partial'
      : 'passed';
    report.semanticValidation = report.structuralProjection === 'passed' ? 'failed' : 'not-run';
    report.status =
      report.semanticValidation === 'failed' ? 'semantic-validation-failed' : 'partially-projected';
    report.issues.push(...result.errors);
    return report;
  }
  report.structuralProjection = report.semanticValidation = 'passed';
  if (report.issues.length) report.status = sourceFailureStatus(report.issues[0]!.code);
  else {
    report.status = 'fully-projected';
    report.definition = { ...body, digest: sha256(canonicalPcx86Json(body)) };
  }
  return report;
}
