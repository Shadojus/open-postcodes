#!/usr/bin/env node
/* @shadojus/open-postcodes — zero-dependency MCP server (JSON-RPC 2.0 over stdio,
 * newline-delimited, protocolVersion 2024-11-05). Tools: postcode_lookup,
 * postcode_locate, postcode_validate, postcode_parse, postcode_nearest, postal_country. */
import fs from 'node:fs';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createPostcodeDirectory, validate, parse, VERSION, FORMATS, countryCode, countryName } from './index.mjs';

export const PROTOCOL_VERSION = '2024-11-05';
const s = (description) => ({ type: 'string', description });
const n = (description) => ({ type: 'number', description });
export const TOOLS = Object.freeze([
  { name: 'postcode_lookup', description: 'Rows stored under one postcode (exact or stored prefix), worldwide or in one country family. Points are approximate.',
    inputSchema: { type: 'object', properties: { code: s('Postcode as typed'), country: s('Optional ISO2 code, name or alias'), limit: n('1-50') }, required: ['code'] } },
  { name: 'postcode_locate', description: 'Every country reading of a postcode with coarser fallbacks (ZIP+4→ZIP, Eircode→routing key, GB unit→district).',
    inputSchema: { type: 'object', properties: { code: s('Postcode'), country: s('Optional country') }, required: ['code'] } },
  { name: 'postcode_validate', description: 'Validate a postcode against one of 250 country grammars (own, shared with a parent, or no postal system).',
    inputSchema: { type: 'object', properties: { code: s('Postcode'), country: s('ISO2 code, name or alias') }, required: ['code', 'country'] } },
  { name: 'postcode_parse', description: 'Find the postcode and the country hint in free text ("D-80331 München", "Sydney NSW 2000").',
    inputSchema: { type: 'object', properties: { text: s('Free text') }, required: ['text'] } },
  { name: 'postcode_nearest', description: 'Reverse lookup: the postcode point nearest to a coordinate.',
    inputSchema: { type: 'object', properties: { lat: n('Latitude'), lng: n('Longitude'), country: s('Optional country'), maxKm: n('Radius in km (default 25)') }, required: ['lat', 'lng'] } },
  { name: 'postal_country', description: 'Postal system, parent system, formats and coverage of one country or territory.',
    inputSchema: { type: 'object', properties: { country: s('ISO2 code, name or alias') }, required: ['country'] } },
]);

export function createMcp({ directory = createPostcodeDirectory() } = {}) {
  const call = (name, args = {}) => {
    switch (name) {
      case 'postcode_lookup': return directory.search(String(args.code ?? ''), { country: args.country, limit: args.limit });
      case 'postcode_locate': return directory.locate(String(args.code ?? ''), { country: args.country });
      case 'postcode_validate': return validate(String(args.code ?? ''), countryCode(args.country) || String(args.country ?? ''));
      case 'postcode_parse': return parse(String(args.text ?? ''));
      case 'postcode_nearest': return directory.nearest(args.lat, args.lng, { country: args.country, maxKm: args.maxKm });
      case 'postal_country': {
        const cc = countryCode(args.country);
        if (!cc) return { status: 'country_unknown', country: String(args.country ?? '') };
        const f = FORMATS[cc];
        return { ...directory.status(cc), name: countryName(cc), formats: f.system === 'none' ? [] : f.full.map((re) => re.source) };
      }
      default: throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
    }
  };
  /** Handle one JSON-RPC message object; returns the response object or null for notifications. */
  const handle = (msg) => {
    const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
    const error = (code, message) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, 'Invalid Request');
    const notification = msg.id === undefined;
    try {
      switch (msg.method) {
        case 'initialize': return reply({ protocolVersion: PROTOCOL_VERSION, capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'open-postcodes', version: VERSION },
          instructions: 'Postal points are approximate location aids, never proof of a deliverable address.' });
        case 'notifications/initialized': case 'notifications/cancelled': return null;
        case 'ping': return reply({});
        case 'tools/list': return reply({ tools: TOOLS });
        case 'tools/call': {
          const name = msg.params?.name;
          if (!TOOLS.some((tool) => tool.name === name)) return error(-32602, `Unknown tool: ${name}`);
          try {
            const result = call(name, msg.params?.arguments || {});
            return reply({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false });
          } catch (e) { return reply({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true }); }
        }
        default: return notification ? null : error(-32601, `Method not found: ${msg.method}`);
      }
    } catch (e) { return error(-32603, String(e?.message || e)); }
  };
  return { handle, call };
}

/** Serve MCP on stdin/stdout until stdin closes. */
export function runMcp({ input = process.stdin, output = process.stdout, ...options } = {}) {
  const { handle } = createMcp(options);
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`); return; }
    const batch = Array.isArray(msg) ? msg.map(handle).filter(Boolean) : handle(msg);
    if (batch && (!Array.isArray(batch) || batch.length)) output.write(`${JSON.stringify(batch)}\n`);
  });
  return new Promise((resolve) => rl.on('close', resolve));
}

const isMain = (() => {
  try {
    return !!process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(fileURLToPath(import.meta.url))).href;
  } catch { return false; }
})();
if (isMain) runMcp();
