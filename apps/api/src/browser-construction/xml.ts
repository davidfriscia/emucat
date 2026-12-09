import { pcx86Compare, pcx86SourcePath } from '@emucat/contracts';
import type { Pcx86ConstructionBody, Pcx86ExcludedDirective } from '@emucat/contracts';
import { SaxesParser } from 'saxes';
import { MAX_XML_BYTES, sha256, SourceFailure } from './source.js';
import type { Pcx86Source } from './source.js';

export interface XmlNode {
  tag: string;
  path: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  raw: string;
  selfClosing: boolean;
  text: boolean;
}

export function sourceReference(value: string, kind: 'xml' | 'asset', from: string): string {
  const path = value.slice(1);
  if (
    !value.startsWith('/') ||
    !pcx86SourcePath.safeParse(path).success ||
    (kind === 'xml' && (!path.startsWith('machines/') || !path.endsWith('.xml')))
  )
    throw new SourceFailure(
      'invalid_reference',
      'Only exact source-root PCx86 references are admitted.',
      from,
    );
  return path;
}

function parseXml(
  bytes: Uint8Array,
  path: string,
  exclude: (path: string, directive: Pcx86ExcludedDirective) => void,
): XmlNode {
  if (bytes.length > MAX_XML_BYTES)
    throw new SourceFailure('source_size', 'XML input exceeds the byte limit.', path);
  const stack: XmlNode[] = [];
  let root: XmlNode | undefined;
  let nodes = 0;
  const reject = (code: string, message: string): never => {
    throw new SourceFailure(code, message, path);
  };
  let xml: string;
  try {
    xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new SourceFailure('malformed_xml', 'XML is not valid UTF-8.', path);
  }
  const parser = new SaxesParser({ xmlns: false, defaultXMLVersion: '1.0', forceXMLVersion: true });
  parser.on('xmldecl', ({ encoding, version }) => {
    if (version !== '1.0' || (encoding && encoding.toUpperCase() !== 'UTF-8'))
      reject('unsafe_xml', 'Only XML 1.0 encoded as UTF-8 is admitted.');
  });
  parser.on('doctype', () =>
    reject('unsafe_xml', 'DOCTYPE and entity declarations are not admitted.'),
  );
  parser.on('cdata', () => reject('unsafe_xml', 'CDATA is not admitted.'));
  parser.on('error', () =>
    reject('malformed_xml', 'XML is malformed or contains an undeclared entity.'),
  );
  parser.on('processinginstruction', ({ target, body }) => {
    if (
      target !== 'xml-stylesheet' ||
      body !== 'type="text/xsl" href="/machines/pcx86/xsl/machine.xsl"' ||
      root
    )
      reject('unsafe_xml', 'Unreviewed processing instruction.');
    exclude(path, 'site-style');
  });
  parser.on('opentag', ({ name: tag, attributes, isSelfClosing }) => {
    if (
      ++nodes > 1024 ||
      stack.length >= 16 ||
      Object.keys(attributes).length > 24 ||
      Object.values(attributes).some((value) => value.length > 8192)
    )
      reject('source_complexity', 'XML exceeds the node, attribute, or nesting limit.');
    const raw = xml.slice(xml.lastIndexOf('<', parser.position - 1), parser.position);
    const node: XmlNode = {
      tag,
      path,
      attrs: attributes,
      children: [],
      raw,
      selfClosing: isSelfClosing,
      text: false,
    };
    const parent = stack.at(-1);
    if (parent) parent.children.push(node);
    else root = node;
    stack.push(node);
  });
  parser.on('text', (text) => {
    const node = stack.at(-1);
    if (node && text.trim()) node.text = true;
  });
  parser.on('closetag', () => {
    stack.pop();
  });
  parser.write(xml).close();
  if (!root) throw new SourceFailure('malformed_xml', 'XML must have one document element.', path);
  return root;
}

export function resolvePcx86Xml(source: Pcx86Source, root: string, rootParsed: () => void) {
  const files = new Map<string, { node: XmlNode; sha256: string }>();
  const excluded: Pcx86ConstructionBody['excluded'] = [];
  const overrides: Pcx86ConstructionBody['overrides'] = [];
  let bytesRead = 0;
  let expanded = 0;
  let substitutions = 0;
  const exclude = (path: string, directive: Pcx86ExcludedDirective) => {
    if (!excluded.some((entry) => entry.path === path && entry.directive === directive)) {
      if (excluded.length === 128)
        throw new SourceFailure('source_complexity', 'Too many excluded directives.', path);
      excluded.push({ path, directive });
    }
  };
  function load(path: string, missingAt: string): XmlNode {
    const cached = files.get(path);
    if (cached) return cached.node;
    if (files.size === 64)
      throw new SourceFailure('closure_limit', 'Source closure exceeds the file limit.', path);
    const bytes = source.readXml(path);
    if (!bytes)
      throw new SourceFailure(
        'missing_reference',
        'Required XML source is absent from the pinned input.',
        missingAt,
      );
    bytesRead += bytes.length;
    if (bytesRead > 1024 * 1024)
      throw new SourceFailure('closure_limit', 'Source closure exceeds the byte limit.', path);
    const node = parseXml(bytes, path, exclude);
    files.set(path, { node, sha256: sha256(bytes) });
    return node;
  }
  function visit(node: XmlNode, chain: string[], depth: number): XmlNode {
    if (++expanded > 4096 || depth > 24)
      throw new SourceFailure(
        'source_complexity',
        'Expanded XML exceeds the node or depth limit.',
        node.path,
      );
    const { ref, ...attrs } = node.attrs;
    if (ref !== undefined) {
      const native = /^<[a-z]+\s+ref="([^"]*)"(.*?)\/>$/.exec(node.raw);
      const tail = native?.[2] ?? '';
      const nativeFields = [...tail.matchAll(/ ([a-z]+)=(['"])(.*?)\2/gi)].map(
        (match) => match[1]!,
      );
      if (
        !native ||
        native[1] !== ref ||
        node.children.length ||
        node.text ||
        nativeFields.length !== Object.keys(attrs).length ||
        nativeFields.some((key) => !Object.hasOwn(attrs, key))
      )
        throw new SourceFailure(
          'ambiguous_reference',
          'Reference syntax is not equivalent to the embedded substitution.',
          node.path,
        );
      const target = sourceReference(ref, 'xml', node.path);
      if (chain.includes(target))
        throw new SourceFailure(
          'reference_cycle',
          'A reference cycles through the pinned closure.',
          node.path,
        );
      if (++substitutions > 64 || chain.length >= 9)
        throw new SourceFailure(
          'closure_limit',
          'Reference expansion exceeds the substitution or nesting limit.',
          node.path,
        );
      const child = load(target, node.path);
      const fields = Object.keys(attrs).sort(pcx86Compare);
      if (
        child.tag !== node.tag ||
        (fields.length &&
          (child.attrs.ref !== undefined ||
            (child.selfClosing && fields.some((key) => !Object.hasOwn(child.attrs, key))) ||
            fields.some((key) =>
              Object.keys(child.attrs).some(
                (existing) => existing !== key && existing.toLowerCase() === key.toLowerCase(),
              ),
            )))
      )
        throw new SourceFailure(
          'ambiguous_reference',
          'Reference target or overrides are ambiguous in the embedded resolver.',
          node.path,
        );
      if (fields.length) overrides.push({ from: node.path, target, tag: node.tag, fields });
      return visit(
        { ...child, attrs: { ...child.attrs, ...attrs } },
        [...chain, target],
        depth + 1,
      );
    }
    return { ...node, children: node.children.map((child) => visit(child, chain, depth + 1)) };
  }
  sourceReference(`/${root}`, 'xml', root);
  const rootNode = load(root, root);
  rootParsed();
  const node = visit(rootNode, [root], 0);
  const closure = [...files.entries()]
    .sort(([a], [b]) => pcx86Compare(a, b))
    .map(([path, file]) => ({ path, sha256: file.sha256 }));
  return { node, closure, overrides, excluded, exclude };
}
