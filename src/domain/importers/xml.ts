import { ImportError } from './common';

/**
 * Small, strict XML reader for activity exports.
 *
 * One code path for the browser and Node, so what the tests cover is what users run. It never
 * expands custom entities: any DOCTYPE is refused, and only the five predefined entities and
 * character references are decoded. Names are lower-cased with the namespace prefix removed,
 * because brands disagree on prefixes (`gpxtpx:hr`, `ns3:hr`, `hr`).
 */
export interface XmlNode<T = unknown> {
  name: string;
  attrs: Record<string, string>;
  text: string;
  children: XmlNode<T>[];
  /** Compact value stored by `onClose` in place of the children (keeps large files cheap). */
  data?: T;
}

const MAX_DEPTH = 64;
const PREDEFINED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

const NOT_READABLE =
  'This file is damaged or incomplete, so it cannot be read. Please export or download it again.';

function localName(qualified: string): string {
  return qualified.slice(qualified.indexOf(':') + 1).toLowerCase();
}

function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  return raw.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{1,8});/gi, (whole, body: string) => {
    if (body[0] !== '#') return Object.hasOwn(PREDEFINED, body) ? PREDEFINED[body] : whole;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

export function parseXml<T>(xml: string, onClose?: (node: XmlNode<T>) => void): XmlNode<T> {
  const openTag = /<([^\s<>\/=!?"'&]+)/y;
  const attribute = /\s+([^\s=\/<>"']+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
  const tagEnd = /\s*(\/?)>/y;
  const closeTag = /<\/([^\s<>\/]+)\s*>/y;

  const stack: XmlNode<T>[] = [];
  let root: XmlNode<T> | undefined;
  let pos = 0;

  const skipPast = (marker: string, from: number): number => {
    const end = xml.indexOf(marker, from);
    if (end < 0) throw new ImportError(NOT_READABLE);
    return end + marker.length;
  };
  const addText = (text: string) => {
    const top = stack[stack.length - 1];
    if (top && (top.text || text.trim())) top.text += text;
  };

  while (pos < xml.length) {
    const lt = xml.indexOf('<', pos);
    if (lt !== pos) addText(decodeEntities(xml.slice(pos, lt < 0 ? xml.length : lt)));
    if (lt < 0) break;
    pos = lt;

    if (xml.startsWith('<!--', pos)) {
      pos = skipPast('-->', pos + 4);
    } else if (xml.startsWith('<![CDATA[', pos)) {
      const end = skipPast(']]>', pos + 9);
      addText(xml.slice(pos + 9, end - 3));
      pos = end;
    } else if (xml.startsWith('<?', pos)) {
      pos = skipPast('?>', pos + 2);
    } else if (xml.startsWith('<!', pos)) {
      throw new ImportError(
        'This file contains XML definitions that activity exports never use, so it was not opened.',
      );
    } else if (xml[pos + 1] === '/') {
      closeTag.lastIndex = pos;
      const match = closeTag.exec(xml);
      const node = stack.pop();
      if (!match || !node || localName(match[1]) !== node.name) throw new ImportError(NOT_READABLE);
      pos = closeTag.lastIndex;
      onClose?.(node);
    } else {
      openTag.lastIndex = pos;
      const match = openTag.exec(xml);
      if (!match || stack.length >= MAX_DEPTH || (root && stack.length === 0)) {
        throw new ImportError(NOT_READABLE);
      }
      pos = openTag.lastIndex;
      const node: XmlNode<T> = { name: localName(match[1]), attrs: {}, text: '', children: [] };
      for (;;) {
        attribute.lastIndex = pos;
        const attr = attribute.exec(xml);
        if (!attr) break;
        // Namespace declarations are not needed and `xmlns:lat="…"` must not look like `lat`.
        if (!/^xmlns(:|$)/i.test(attr[1])) {
          node.attrs[localName(attr[1])] = decodeEntities(attr[2] ?? attr[3] ?? '');
        }
        pos = attribute.lastIndex;
      }
      tagEnd.lastIndex = pos;
      const end = tagEnd.exec(xml);
      if (!end) throw new ImportError(NOT_READABLE);
      pos = tagEnd.lastIndex;

      if (stack.length > 0) stack[stack.length - 1].children.push(node);
      else root = node;
      if (end[1]) onClose?.(node);
      else stack.push(node);
    }
  }

  if (!root || stack.length > 0) throw new ImportError(NOT_READABLE);
  return root;
}

export function childrenNamed<T>(node: XmlNode<T> | undefined, name: string): XmlNode<T>[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

/** Follows direct children only, e.g. `child(lap, 'averageheartratebpm', 'value')`. */
export function child<T>(node: XmlNode<T> | undefined, ...path: string[]): XmlNode<T> | undefined {
  let current = node;
  for (const name of path) current = current?.children.find((c) => c.name === name);
  return current;
}

export function childText<T>(node: XmlNode<T> | undefined, ...path: string[]): string | undefined {
  return child(node, ...path)?.text.trim() || undefined;
}

/** First descendant with one of these names (names are tried in order of preference). */
export function descendant<T>(
  node: XmlNode<T> | undefined,
  names: readonly string[],
): XmlNode<T> | undefined {
  if (!node) return undefined;
  const find = (parent: XmlNode<T>, name: string): XmlNode<T> | undefined => {
    for (const c of parent.children) {
      const hit = c.name === name ? c : find(c, name);
      if (hit) return hit;
    }
    return undefined;
  };
  for (const name of names) {
    const hit = find(node, name);
    if (hit) return hit;
  }
  return undefined;
}

/** Strict number: a missing or empty value is `undefined`, never 0. */
export function toNumber(text: string | undefined): number | undefined {
  const trimmed = text?.trim();
  if (!trimmed || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

/** ISO 8601 date-time in ms. GPX and TCX times are UTC, so a missing zone means UTC, not local. */
export function toTimeMs(text: string | undefined): number | undefined {
  const match = text
    ?.trim()
    .match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:?\d\d)?$/i);
  if (!match) return undefined;
  const zone = (match[2] ?? 'Z').toUpperCase().replace(/^([+-]\d\d)(\d\d)$/, '$1:$2');
  const value = Date.parse(match[1] + zone);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}
