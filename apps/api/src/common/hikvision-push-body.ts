/**
 * Body parsing for the Hikvision push receiver. Terminals configured with an
 * HTTP listening host push events as `multipart/form-data` (a JSON part, often
 * named `event_log`, plus optional face pictures) or, on older firmware, as XML
 * (`EventNotificationAlert`). Fastify has no parser for either, so without these
 * a real terminal's push is rejected with 415 before reaching the handler.
 *
 * Pure functions + one registration helper. Untrusted input: never throws —
 * an unparseable body becomes `{}` / `null` and the handler acknowledges it as
 * "nothing to ingest".
 */

/** JSON parts of a multipart body, merged (pictures and other binary parts are ignored). */
export function parseMultipartJson(body: Buffer, contentType: string): Record<string, unknown> {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (m?.[1] ?? m?.[2] ?? '').trim();
  if (!boundary) return {};
  const raw = body.toString('latin1'); // byte-preserving; binary parts stay intact
  const out: Record<string, unknown> = {};
  for (const chunk of raw.split(`--${boundary}`)) {
    const sep = chunk.indexOf('\r\n\r\n');
    if (sep < 0) continue;
    const headers = chunk.slice(0, sep).toLowerCase();
    const content = Buffer.from(chunk.slice(sep + 4).replace(/\r\n$/, ''), 'latin1')
      .toString('utf8')
      .trim();
    const isJson = headers.includes('application/json') || content.startsWith('{');
    const isXml = headers.includes('xml') || content.startsWith('<');
    if (isJson) {
      try {
        const parsed = JSON.parse(content);
        if (parsed && typeof parsed === 'object') Object.assign(out, parsed);
      } catch {
        /* skip a broken part */
      }
    } else if (isXml) {
      const parsed = parseHikvisionXml(content);
      if (parsed) Object.assign(out, parsed);
    }
  }
  return out;
}

const NUMERIC_KEYS = new Set(['majorEventType', 'subEventType', 'major', 'minor', 'serialNo']);

/**
 * Minimal reader for Hikvision `EventNotificationAlert` XML: returns
 * `{ dateTime, eventType, AccessControllerEvent: { leaf fields } }`, or null.
 * Only flat leaf tags are read — enough for the punch fields we ingest.
 */
export function parseHikvisionXml(xml: string): Record<string, unknown> | null {
  if (typeof xml !== 'string' || !xml.includes('<')) return null;
  const leaves = (s: string): Record<string, unknown> => {
    const o: Record<string, unknown> = {};
    for (const t of s.matchAll(/<([A-Za-z][\w]*)>([^<]*)<\/\1>/g)) {
      const k = t[1]!;
      const v = t[2]!.trim();
      if (!(k in o)) o[k] = NUMERIC_KEYS.has(k) && /^\d+$/.test(v) ? Number(v) : v;
    }
    return o;
  };
  const block = /<AccessControllerEvent>([\s\S]*?)<\/AccessControllerEvent>/.exec(xml);
  const top = leaves(block ? xml.replace(block[0], '') : xml);
  if (!block) return Object.keys(top).length ? top : null;
  return { ...top, AccessControllerEvent: leaves(block[1]!) };
}

export interface ContentTypeParserHost {
  addContentTypeParser(
    type: string | string[] | RegExp,
    opts: { parseAs: 'buffer' | 'string'; bodyLimit?: number },
    parser: (
      req: unknown,
      body: Buffer | string,
      done: (err: Error | null, v?: unknown) => void,
    ) => void,
  ): void;
}

/** Registers the multipart + XML parsers on the Fastify instance. */
export function registerHikvisionPushParsers(fastify: ContentTypeParserHost): void {
  fastify.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (req, body, done) => {
    const ct = String(
      (req as { headers?: Record<string, string | undefined> }).headers?.['content-type'] ?? '',
    );
    done(null, parseMultipartJson(body as Buffer, ct));
  });
  fastify.addContentTypeParser(
    ['application/xml', 'text/xml'],
    { parseAs: 'string' },
    (_req, body, done) => done(null, parseHikvisionXml(String(body)) ?? {}),
  );
}
