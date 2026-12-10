// node --test test/  (runs against build/, so `npm run compile` first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { downloadEmote } from '../build/emote.js';

// A CDN like 7TV/Twitch today: no Last-Modified header.
async function cdn(t, files) {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    const body = files[req.url];
    if (body == null) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'image/png' }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, hits: () => hits };
}

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emote-archiver-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('saves emotes from a CDN without Last-Modified and versions changes', async (t) => {
  const files = { '/e/1': 'v1' };
  const { base } = await cdn(t, files);
  const out = tmp(t);
  const emote = { name: 'e-1', url: `${base}/e/1`, ext: '.png' };

  await downloadEmote(out, emote);
  assert.equal(fs.readFileSync(path.join(out, 'e-1.png'), 'utf8'), 'v1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'e-1.json'))).count, 1);

  // unchanged: nothing new
  await downloadEmote(out, emote);
  assert.deepEqual(fs.readdirSync(out).sort(), ['e-1.json', 'e-1.png']);

  // new art under the same id (Twitch sub emote update): old one kept as .1
  files['/e/1'] = 'v2';
  await downloadEmote(out, emote);
  assert.equal(fs.readFileSync(path.join(out, 'e-1.png'), 'utf8'), 'v2');
  assert.equal(fs.readFileSync(path.join(out, 'e-1.1.png'), 'utf8'), 'v1');
  const meta = JSON.parse(fs.readFileSync(path.join(out, 'e-1.json')));
  assert.equal(meta.count, 2);
  assert.ok(meta.modified['e-1'] && meta.modified['e-1.1']);
});

test('immutable emotes are fetched once', async (t) => {
  const { base, hits } = await cdn(t, { '/7tv/2x.webp': 'img' });
  const out = tmp(t);
  const emote = { name: 'X-2x.webp', url: `${base}/7tv/2x.webp`, ext: '', immutable: true };
  await downloadEmote(out, emote);
  await downloadEmote(out, emote);
  assert.equal(fs.readFileSync(path.join(out, 'X-2x.webp'), 'utf8'), 'img');
  assert.equal(hits(), 1);
});

test('error responses are not saved', async (t) => {
  const { base } = await cdn(t, {});
  const out = tmp(t);
  await downloadEmote(out, { name: 'gone', url: `${base}/gone`, ext: '.png' });
  assert.deepEqual(fs.readdirSync(out), []);
});
