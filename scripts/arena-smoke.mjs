#!/usr/bin/env node
// Dev-only Are.na v3 contract check. NOT product code; the app never reads .env.
//
//   node scripts/arena-smoke.mjs [--channel <slug-or-id>]
//
// Reads ARENA_KEY from the environment or from ./.env and makes exactly three
// GET requests to https://api.are.na/v3, all with `Authorization: Bearer`:
//
//   1. /me
//   2. /users/<your id>/contents?type=Channel&per=5&page=1
//   3. /channels/<slug>/contents?per=10&page=1
//      (<slug> is --channel, or else the first public/closed channel from 2)
//
// It writes nothing and prints only non-sensitive summaries: tier, counts,
// visibility, block types, content types, hostnames, and which fields the app
// relies on are present. It never prints the token, your id/slug/name/email,
// channel titles, or full URLs.
//
// It never fetches originals or thumbnails. The originals CDN sits behind an
// AWS WAF that challenges non-browser clients, and impersonating a browser is
// off the table; originals are verified in the app's real webview instead.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const API = 'https://api.are.na/v3';
const SUPPORTED = new Set(['image/gif', 'image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

function readKey() {
  if (process.env.ARENA_KEY) return process.env.ARENA_KEY.trim();
  let text;
  try {
    text = readFileSync(resolve(process.cwd(), '.env'), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return null;
    throw error;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?ARENA_KEY\s*=\s*(.*)\s*$/.exec(line);
    if (match) return match[1].replace(/^(['"])(.*)\1$/, '$2').trim() || null;
  }
  return null;
}

function parseArgs(argv) {
  const index = argv.indexOf('--channel');
  return { channel: index >= 0 ? argv[index + 1] ?? null : null };
}

const key = readKey();
if (!key) {
  console.error('ARENA_KEY is not set in the environment or ./.env.');
  process.exit(2);
}
const redact = (text) => String(text).split(key).join('[redacted]');

let requests = 0;
async function get(path, query = {}) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  requests += 1;
  let response;
  try {
    response = await fetch(url, { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
  } catch (error) {
    throw new Error(`network error on ${path.split('/')[1]}: ${redact(error instanceof Error ? error.message : error)}`);
  }
  const remaining = response.headers.get('x-ratelimit-remaining');
  const label = path.replace(/\/users\/[^/]+/, '/users/<me>').replace(/\/channels\/[^/]+/, '/channels/<slug>');
  console.log(`GET ${label} -> ${response.status}${remaining !== null ? ` (rate limit remaining: ${remaining})` : ''}`);
  const text = await response.text();
  if (!response.ok) {
    let message = '';
    try {
      const body = JSON.parse(text);
      message = body?.details?.message ?? (typeof body?.error === 'string' ? body.error : body?.error?.message) ?? '';
    } catch {
      // Error bodies are informational only; the status line is already printed.
    }
    throw new Error(`HTTP ${response.status}${message ? `: ${redact(message)}` : ''}`);
  }
  return JSON.parse(text);
}

const has = (obj, keyName) => obj !== null && typeof obj === 'object' && obj[keyName] !== undefined;
const tally = (values) => {
  const counts = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
};
const metaSummary = (meta) =>
  meta && typeof meta === 'object'
    ? `page ${meta.current_page}/${meta.total_pages}, total ${meta.total_count}, has_more_pages=${meta.has_more_pages}, next_page=${meta.next_page}`
    : 'MISSING meta';

function host(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '(unparseable)';
  }
}

async function main() {
  const { channel: channelArg } = parseArgs(process.argv.slice(2));

  const me = await get('/me');
  console.log(`  /me fields: id=${typeof me.id} slug=${typeof me.slug} name=${typeof me.name} tier=${JSON.stringify(me.tier)}`);
  console.log(`  search would be ${me.tier === 'free' || me.tier === 'guest' ? 'disabled' : 'enabled'} for this tier`);

  const channels = await get(`/users/${encodeURIComponent(me.id)}/contents`, { type: 'Channel', per: 5, page: 1 });
  const list = Array.isArray(channels.data) ? channels.data : [];
  console.log(`  channels: ${metaSummary(channels.meta)}`);
  console.log(`  this page: ${list.length} entries, types ${JSON.stringify(tally(list.map((c) => c.type)))}, visibility ${JSON.stringify(tally(list.map((c) => c.visibility)))}`);
  console.log(`  channel fields present: ${['id', 'slug', 'title', 'visibility', 'counts'].map((f) => `${f}=${list.every((c) => has(c, f))}`).join(' ')}`);

  const target = channelArg ?? list.find((c) => c.visibility !== 'private')?.slug ?? null;
  if (!target) {
    console.log('No non-private channel on the first page; pass --channel <slug> to check contents.');
    return;
  }
  const contents = await get(`/channels/${encodeURIComponent(target)}/contents`, { per: 10, page: 1 });
  const blocks = Array.isArray(contents.data) ? contents.data : [];
  console.log(`  contents (${channelArg ? 'requested channel' : 'first non-private channel'}): ${metaSummary(contents.meta)}`);
  console.log(`  entry types: ${JSON.stringify(tally(blocks.map((b) => b.type)))}`);
  console.log(`  block states: ${JSON.stringify(tally(blocks.filter((b) => b.type !== 'Channel').map((b) => b.state)))}`);

  const withImage = blocks.filter((b) => b.image && typeof b.image === 'object');
  console.log(`  image.content_type: ${JSON.stringify(tally(withImage.map((b) => `${b.type}:${b.image.content_type}`)))}`);
  console.log(`  image.src hosts: ${JSON.stringify(tally(withImage.map((b) => host(b.image.src))))}`);
  console.log(`  square.src hosts: ${JSON.stringify(tally(withImage.map((b) => host(b.image.square?.src))))}`);
  const attachments = blocks.filter((b) => b.type === 'Attachment' && b.attachment);
  if (attachments.length > 0) {
    console.log(`  attachment content types: ${JSON.stringify(tally(attachments.map((b) => b.attachment.content_type)))}`);
    console.log(`  attachment.url hosts: ${JSON.stringify(tally(attachments.map((b) => host(b.attachment.url))))}`);
  }
  const importable = blocks.filter(
    (b) =>
      ((b.type === 'Image' || b.type === 'Embed') && SUPPORTED.has(String(b.image?.content_type).toLowerCase())) ||
      (b.type === 'Attachment' && SUPPORTED.has(String(b.attachment?.content_type).toLowerCase())),
  );
  const nullDims = importable.filter((b) => b.image && (b.image.width === null || b.image.height === null));
  console.log(`  importable by the client's rule: ${importable.length}/${blocks.length} (null width/height: ${nullDims.length})`);
  console.log(`\nDone: ${requests} requests. No originals were fetched.`);
}

main().catch((error) => {
  console.error(`arena-smoke failed after ${requests} request(s): ${redact(error instanceof Error ? error.message : error)}`);
  process.exit(1);
});
