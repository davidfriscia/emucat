import type { Evidence } from '../../src/box86-hardware/profile.js';

const quoted = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/y;
const trivia = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const blank = (text: string) => text.replace(/[^\n]/g, ' ');

export interface Fragment {
  text: string;
  offset: number;
}

export class Source {
  readonly code: string;
  private readonly lines = [0];
  private readonly conditionByLine: string[][] = [];

  constructor(
    readonly path: string,
    text: string,
  ) {
    let active: string[] = [];
    const guard = path.endsWith('.h')
      ? /^\s*#ifndef[ \t]+(\w+)[ \t]*\r?\n[ \t]*#define[ \t]+\1\b/m.exec(text)?.[1]
      : undefined;
    this.code = text
      .replace(trivia, (token) => (token.startsWith('/') ? blank(token) : token))
      .split('\n')
      .map((line, index) => {
        this.lines[index + 1] = (this.lines[index] ?? 0) + line.length + 1;
        this.conditionByLine[index] = active;
        const directive = /^\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(.*)/.exec(line);
        if (directive) {
          const [, kind, term] = directive;
          if (kind === 'endif') active = active.slice(0, -1);
          else if (kind === 'elif' || kind === 'else') {
            active = [
              ...active.slice(0, -1),
              `${active.at(-1)}; #${kind} ${term?.trim() ?? ''}`.trim(),
            ];
          } else {
            active = [
              ...active,
              kind === 'ifndef' && term?.trim() === guard ? '' : `#${kind} ${term?.trim() ?? ''}`,
            ];
          }
        }
        return /^\s*#/.test(line) ? blank(line) : line;
      })
      .join('\n');
  }

  evidence(offset: number, symbol: string): Evidence {
    let low = 0;
    let high = this.lines.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (this.lines[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return { path: this.path, line: low + 1, symbol };
  }

  conditions(offset: number): string[] | undefined {
    const active = this.conditionByLine[this.evidence(offset, '').line - 1]?.filter(Boolean);
    return active?.length ? active : undefined;
  }

  array(symbol: string): Fragment[] | undefined {
    const match = new RegExp(String.raw`\b${symbol}\s*\[[^\]\n]*\]\s*=\s*\{`).exec(this.code);
    if (!match) return;
    const start = match.index + match[0].length - 1;
    return list(this.group(start));
  }

  group(start: number): Fragment {
    return { text: this.code.slice(start, endOfGroup(this.code, start) + 1), offset: start };
  }
}

function nextToken(text: string, index: number) {
  quoted.lastIndex = index;
  return quoted.exec(text)?.[0].length ?? 1;
}

function endOfGroup(text: string, start: number): number {
  let depth = 1;
  for (let i = start + 1; i < text.length; i += nextToken(text, i)) {
    const token = text[i]!;
    if ('{(['.includes(token)) depth++;
    if ('})]'.includes(token) && --depth === 0) return i;
  }
  throw new Error('Unclosed upstream initializer');
}

export function list(fragment: Fragment): Fragment[] {
  const { text, offset } = fragment;
  if (!text.startsWith('{') || !text.endsWith('}')) return [];
  const result: Fragment[] = [];
  let last = 1;
  const push = (end: number) => {
    const item = text.slice(last, end);
    if (item.trim()) result.push({ text: item.trim(), offset: offset + last + item.search(/\S/) });
    last = end + 1;
  };
  for (let i = 1; i < text.length - 1; i += nextToken(text, i)) {
    if ('{(['.includes(text[i]!)) i = endOfGroup(text, i);
    if (text[i] === ',') push(i);
  }
  push(text.length - 1);
  return result;
}

export function fields(fragment: Fragment): Map<string, Fragment> {
  const result = new Map<string, Fragment>();
  for (const part of list(fragment)) {
    const match = /^\.(\w+)\s*=\s*/.exec(part.text);
    if (match)
      result.set(match[1]!, {
        text: part.text.slice(match[0].length),
        offset: part.offset + match[0].length,
      });
    else if (part.text.startsWith('{')) {
      for (const [key, value] of fields(part)) result.set(key, value);
    }
  }
  return result;
}

export function literal(text = ''): string | undefined {
  if (!/^"(?:\\.|[^"\\])*"$/.test(text)) return;
  // The supported C strings use JSON escapes or C's escaped apostrophe/question mark.
  try {
    return JSON.parse(text.replace(/\\(['?])/g, '$1')) as string;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

export function number(text = ''): number | undefined {
  text = text.trim().replace(/^\(([^()]*)\)$/, '$1');
  const members = text.split('/');
  if (
    members.length > 2 ||
    members.some(
      (member) => !/^\s*-?(?:0x[\da-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)[ulf]*\s*$/i.test(member),
    )
  )
    return;
  const [a, b = 1] = members.map((member) =>
    Number(member.trim().replace(/^((?:0x[\da-f]+)|[-+\d.e]+)[ulf]*$/i, '$1')),
  );
  const value = a! / b;
  return Number.isFinite(value) ? value : undefined;
}

// Only unions/removals/aliases of named flags, not a C evaluator or preprocessor.
export function flagNames(
  expression: string,
  definitions = new Map<string, string>(),
  seen: string[] = [],
): string[] | undefined {
  const tokens = expression.replace(/\s/g, '').match(/\w+|&~|[()|]|./g) ?? [];
  let at = 0;
  function term(): Set<string> | undefined {
    const token = tokens[at++];
    if (token === '(') {
      const group = union();
      return tokens[at++] === ')' ? group : undefined;
    }
    if (!token || !/^\w+$/.test(token) || seen.includes(token)) return;
    if (/^(?:0x[\da-f]+|\d+)[ul]*$/i.test(token)) return new Set();
    const definition = definitions.get(token);
    const names =
      definition && !/^(?:\(?0x[\da-f]+[ul]*\)?|\(?\d+[ul]*\)?)$/i.test(definition)
        ? flagNames(definition, definitions, [...seen, token])
        : [token];
    return names && new Set(names);
  }
  function removal(): Set<string> | undefined {
    const names = term();
    if (!names) return;
    while (tokens[at] === '&~') {
      at++;
      const remove = term();
      if (!remove) return;
      for (const name of remove) names.delete(name);
    }
    return names;
  }
  function union(): Set<string> | undefined {
    const names = removal();
    if (!names) return;
    while (tokens[at] === '|') {
      at++;
      const add = removal();
      if (!add) return;
      for (const name of add) names.add(name);
    }
    return names;
  }
  const result = union();
  if (result && at === tokens.length) return [...result].sort();
}

export function macros(text: string, prefix: string): Map<string, string> {
  const clean = text
    .replace(trivia, (token) => (token.startsWith('/') ? blank(token) : token))
    .replace(/\\\r?\n/g, ' ');
  return new Map(
    [
      ...clean.matchAll(
        new RegExp(String.raw`^\s*#\s*define[ \t]+(${prefix}\w+)[ \t]+([^\n]+)`, 'gm'),
      ),
    ].map((match) => [match[1]!, match[2]!.trim()]),
  );
}
