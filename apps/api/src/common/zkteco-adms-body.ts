import type { ContentTypeParserHost } from './hikvision-push-body.js';

/**
 * ZKTeco ADMS terminals upload plain text (ATTLOG rows, `ID=…&Return=…` command
 * results) under content types Fastify does not parse by default
 * (`application/push`, octet-stream); without these parsers their uploads are
 * rejected with 415. Bodies are kept as raw text — the ADMS receiver parses them
 * itself. No other route accepts these types. (form-urlencoded is already parsed
 * by Nest's Fastify adapter; admsBodyText rebuilds the text from it.)
 */
export function registerZktecoAdmsParsers(fastify: ContentTypeParserHost): void {
  fastify.addContentTypeParser(
    ['application/push', 'application/octet-stream'],
    { parseAs: 'string', bodyLimit: 5 * 1024 * 1024 },
    (_req, body, done) => done(null, String(body)),
  );
}
