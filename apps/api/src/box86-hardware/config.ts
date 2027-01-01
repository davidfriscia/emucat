export const configByteLimit = 1024 * 1024;
const maxDiagnostics = 256;

export type Resolution =
  'explicit' | 'defaulted' | 'derived' | 'inferred' | 'unknown' | 'unsupported';
export interface Field<T> {
  value: T | null;
  resolution: Resolution;
  line?: number;
}

export function resolved<T>(value: T, resolution: Resolution, line?: number): Field<T> {
  return { value, resolution, line };
}

export interface Diagnostic {
  code: string;
  line?: number;
  subject?: string;
}

interface Entry {
  value: string;
  line: number;
}

export class Config {
  private readonly sections = new Map<string, Map<string, Entry>>();
  readonly diagnostics: Diagnostic[] = [];

  constructor(text: string, ignorePartialFinalLine = true) {
    if (
      text.length > configByteLimit ||
      new TextEncoder().encode(text).byteLength > configByteLimit
    )
      throw new Error('Configuration exceeds 1 MiB.');
    if (text.includes('\0')) throw new Error('Configuration contains a NUL character.');
    text = text.replace(/^\uFEFF/, '');
    let active: Map<string, Entry> | undefined = new Map();
    this.sections.set('', active);
    const lines = text.split(/\r?\n/);
    // Both qualified readers check feof immediately after fgetws and discard its final partial line.
    const tail = ignorePartialFinalLine ? lines.pop() : undefined;
    for (let i = 0; i < lines.length; i++) {
      const line = i + 1;
      if (lines[i]!.length >= 1023) {
        this.note('unsupported_line_length', line);
        active = undefined;
        continue;
      }
      const content = lines[i]!.replace(/^[ \t]+/, '');
      if (!content || /^[#;]/.test(content)) continue;
      if (content.startsWith('[')) {
        const end = content.indexOf(']');
        if (end === -1) {
          this.note('malformed_section', line);
          continue;
        }
        const name = content.slice(1, end);
        if (this.sections.has(name)) {
          this.note('shadowed_section', line);
          active = undefined;
        } else {
          active = new Map();
          this.sections.set(name, active);
        }
        continue;
      }
      if (!active) continue;
      // Only a space or '=' ends the upstream key; separator runs may contain just spaces.
      const match = /^([^ =]+)[ =]+([^ =].*|[^ =])$/.exec(content);
      if (!match) {
        this.note('incomplete_assignment', line);
        continue;
      }
      const [, name, value] = match;
      if (active.has(name!)) {
        this.note('shadowed_key', line);
      } else {
        active.set(name!, { line, value: value! });
      }
    }
    if (tail) this.note('unterminated_final_line_ignored', lines.length + 1);
  }

  note(code: string, line?: number, subject?: string) {
    if (this.diagnostics.length < maxDiagnostics - 1)
      this.diagnostics.push({ code, line, subject });
    else if (this.diagnostics.length === maxDiagnostics - 1)
      this.diagnostics.push({ code: 'diagnostics_limited' });
  }

  get(section: string, key: string): Entry | undefined {
    return this.sections.get(section)?.get(key);
  }

  hasSection(section: string): boolean {
    return this.sections.has(section);
  }

  preferSection(section: string, legacy?: string): string {
    // Loaders rename the first legacy section in place; duplicate canonical sections still use first match.
    const wanted = legacy ? new Set([section, legacy]) : new Set([section]);
    return [...this.sections.keys()].find((name) => wanted.has(name)) ?? section;
  }

  int(section: string, key: string, fallback: number, version: string): Field<number> {
    const entry = this.get(section, key);
    if (!entry) return resolved(fallback, 'defaulted');
    const converted = parseIntPrefix(entry.value, version !== '4.2.1');
    if (converted.status === 'valid') {
      if (converted.partial) this.note('numeric_prefix', entry.line, key);
      return resolved(converted.value, 'explicit', entry.line);
    }
    this.note(
      converted.status === 'range' ? 'numeric_out_of_range' : 'malformed_integer',
      entry.line,
      key,
    );
    return { value: null, resolution: 'unknown', line: entry.line };
  }

  flag(section: string, key: string, fallback: boolean, version: string): Field<boolean> {
    const value = this.int(section, key, Number(fallback), version);
    return { ...value, value: value.value === null ? null : value.value !== 0 };
  }

  double(section: string, key: string, fallback: number): Field<number> {
    const entry = this.get(section, key);
    if (!entry) return resolved(fallback, 'defaulted');
    const token = entry.value.trimStart();
    const match = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(token)?.[0];
    if (match && !/^[+-]?0x/i.test(token) && Number.isFinite(Number(match))) {
      if (match.length !== token.trimEnd().length) this.note('numeric_prefix', entry.line, key);
      return resolved(Number(match), 'explicit', entry.line);
    }
    this.note('malformed_or_unsupported_double', entry.line, key);
    return { value: null, resolution: 'unknown', line: entry.line };
  }
}

export function parseIntPrefix(
  text: string,
  boolean = false,
): { status: 'valid'; value: number; partial: boolean } | { status: 'malformed' | 'range' } {
  if (boolean && /^(?:true|false)$/i.test(text))
    return { status: 'valid', value: Number(text.toLowerCase() === 'true'), partial: false };
  const token = text.trimStart();
  const match = /^([+-]?)(0[xX][0-9a-fA-F]+|0[0-7]*|[1-9]\d*)/.exec(token);
  if (!match || /^[+-]?0x(?![\da-f])/i.test(token)) return { status: 'malformed' };
  const digits = match[2]!;
  const radix = /^0x/i.test(digits) ? 16 : digits.startsWith('0') ? 8 : 10;
  const value = Number.parseInt(digits, radix) * (match[1] === '-' ? -1 : 1);
  if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
    return { status: 'range' };
  return {
    status: 'valid',
    value: value || 0,
    partial: match[0].length !== token.trimEnd().length,
  };
}

// Do not return path-like, quoted, control-containing, or arbitrary free-form selector text.
export function safeId(text: string): string | null {
  return /^[A-Za-z0-9_][A-Za-z0-9_.+&-]{0,79}$/.test(text) ? text : null;
}
