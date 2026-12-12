// Fixes from newsroom testing: camcorder MTS files, folders, phone voice recordings, translation key in Admin.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'newsdesk-fb-'));
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
const { default: app } = await import('../src/server.js');
const { describeApiError } = await import('../src/translate.js');
const { default: Anthropic } = await import('@anthropic-ai/sdk');

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const tmp = (f) => path.join(process.env.DATA_DIR, f);
const probe = (file, entries) => spawnSync('ffprobe', ['-v', 'error', ...entries, '-of', 'csv=p=0', file]).stdout.toString().trim();
let server, base, admin, camera;

async function login(email, password) {
  const r = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
  return r.headers.get('set-cookie').split(';')[0];
}
const call = async (cookie, p, method = 'GET', body) => {
  const res = await fetch(base + p, { method, headers: { cookie, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};

async function upload(cookie, file, mime, extra) {
  const data = fs.readFileSync(file);
  const { body: init } = await call(cookie, '/uploads', 'POST', { name: path.basename(file), size: data.length, mime });
  assert.ok(init.id, JSON.stringify(init));
  const total = Math.ceil(data.length / init.chunkSize);
  // Three at a time, like the browser.
  const queue = [...Array(total).keys()];
  await Promise.all([0, 1, 2].map(async () => {
    for (let i; (i = queue.shift()) !== undefined;) {
      const r = await fetch(`${base}/uploads/${init.id}?chunk=${i}`, { method: 'PUT', headers: { cookie }, body: data.subarray(i * init.chunkSize, (i + 1) * init.chunkSize) });
      assert.equal(r.status, 200);
    }
  }));
  const { body } = await call(cookie, `/uploads/${init.id}/complete`, 'POST', extra);
  return { id: body.id, chunks: total };
}

async function waitReady(id) {
  for (let i = 0; i < 600; i++) {
    const { body } = await call(admin, `/assets/${id}`);
    if (body.status !== 'processing') return body;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('processing timed out');
}

before(async () => {
  server = app.listen(0);
  base = `http://localhost:${server.address().port}/api`;
  admin = await login('admin@newsdesk.local', 'changeme123');
  await call(admin, '/users', 'POST', { name: 'Cam', email: 'cam@x.in', password: 'camera123', role: 'cameraman' });
  camera = await login('cam@x.in', 'camera123');
});

after(() => server.close());

test('camcorder MTS (1080i, AC3) becomes an MP4 editors can open, in a folder', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const mts = tmp('00012.MTS');
  const made = spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=25:duration=6', '-f', 'lavfi', '-i', 'sine=duration=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '30M', '-flags', '+ildct+ilme', '-top', '1', '-c:a', 'ac3', '-f', 'mpegts', mts]);
  assert.equal(made.status, 0, made.stderr?.toString());
  const size = fs.statSync(mts).size;

  // macOS often labels .mts as a 3D model file; the upload must still be accepted as video.
  const { id, chunks } = await upload(camera, mts, 'model/vnd.mts', { note: 'ಸದನ ಕಲಾಪ', folder: ' Assembly / Day 1 ' });
  assert.ok(chunks >= 2, `expected a multi-chunk upload, got ${chunks}`);
  const a = await waitReady(id);
  assert.equal(a.status, 'ready', a.error);
  assert.equal(a.folder, 'Assembly Day 1');
  assert.match(a.original_file, /\.mp4$/);
  assert.equal(a.mime, 'video/mp4');
  assert.ok(Math.abs(a.size - size) / size < 0.2, `remuxed size ${a.size} should be close to ${size}`);
  assert.equal(fs.readdirSync(tmp('library')).some((f) => /\.mts$/i.test(f)), false, 'camcorder file removed after conversion');

  const edit = tmp(`library/${a.original_file}`);
  assert.equal(probe(edit, ['-select_streams', 'v', '-show_entries', 'stream=codec_name,width,height']), 'h264,1920,1080');
  assert.equal(probe(edit, ['-select_streams', 'a', '-show_entries', 'stream=codec_name']), 'aac');
  assert.equal(probe(tmp(`library/${a.web_file}`), ['-select_streams', 'v', '-show_entries', 'stream=field_order']), 'progressive');
  assert.ok(a.frames.length >= 6 && a.frames.length <= 7, `frames: ${a.frames.length}`);

  const dl = await fetch(`${base}/assets/${id}/original`, { headers: { cookie: admin } });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /00012\.mp4/);
});

test('folders: list, filter, rename', async () => {
  const jpg = tmp('p.jpg');
  if (hasFfmpeg) spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=red:size=320x240', '-frames:v', '1', jpg]);
  else fs.writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const { id } = await upload(camera, jpg, '', { folder: 'Gokak Falls' }); // no type from browser: decided by extension
  const folders = (await call(admin, '/folders')).body;
  assert.ok(folders.some((f) => f.name === 'Gokak Falls' && f.count === 1), JSON.stringify(folders));
  assert.deepEqual((await call(admin, '/assets?folder=Gokak%20Falls&all=1')).body.map((x) => x.id), [id]);
  assert.equal((await call(admin, `/assets?q=${encodeURIComponent('Gokak Falls')}&all=1`)).body.length, 1);
  await call(admin, `/assets/${id}`, 'PATCH', { folder: 'Gokak Falls 12 Dec' });
  assert.equal((await call(admin, '/assets?folder=Gokak%20Falls&all=1')).body.length, 0);
  assert.equal((await call(admin, `/assets/${id}`)).body.folder, 'Gokak Falls 12 Dec');
  assert.equal((await call(admin, '/uploads', 'POST', { name: 'notes.pdf', size: 10, mime: 'application/pdf' })).status, 400);
});

test('voice notes from phone apps upload even without a file type', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const { body: { id } } = await call(admin, '/stories', 'POST', {});
  const send = async (buf, name, type) => {
    const form = new FormData();
    form.append('file', new Blob([buf], type ? { type } : {}), name);
    const r = await fetch(`${base}/stories/${id}/voiceover`, { method: 'POST', headers: { cookie: admin }, body: form });
    return { status: r.status, body: await r.json() };
  };
  spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=duration=2', '-c:a', 'libopus', tmp('PTT-20261212.opus')]);
  spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=duration=2', tmp('memo.wav')]);
  assert.equal((await send(fs.readFileSync(tmp('PTT-20261212.opus')), 'PTT-20261212.opus', 'application/octet-stream')).status, 200);
  assert.equal((await send(fs.readFileSync(tmp('memo.wav')), 'memo.wav', '')).status, 200);
  const bad = await send(Buffer.from('not audio at all'), 'fake.mp3', 'audio/mpeg');
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /no audio we can read/);
  const story = (await call(admin, `/stories/${id}`)).body;
  assert.deepEqual(story.voiceovers.map((v) => v.mime), ['audio/mp4', 'audio/mp4']);
});

test('translation key can be added in Admin, is never shown in full, and errors read clearly', async () => {
  const key = 'sk-ant-api03-' + 'x'.repeat(40) + 'WXYZ';
  assert.equal((await call(admin, '/settings')).body.translation.source, 'none');
  assert.equal((await call(admin, '/me')).body.translationAvailable, false);
  assert.equal((await call(admin, '/settings', 'PATCH', { anthropicApiKey: 'hello' })).status, 400);
  assert.equal((await call(camera, '/settings', 'PATCH', { anthropicApiKey: key })).status, 403);
  assert.equal((await call(admin, '/settings', 'PATCH', { anthropicApiKey: key })).status, 200);
  const s = (await call(admin, '/settings')).body.translation;
  assert.equal(s.source, 'admin');
  assert.ok(!s.savedKeyHint.includes('x'.repeat(20)) && s.savedKeyHint.endsWith('WXYZ'), s.savedKeyHint);
  assert.equal((await call(admin, '/me')).body.translationAvailable, true);
  await call(admin, '/settings', 'PATCH', { anthropicApiKey: '' });
  assert.equal((await call(admin, '/settings')).body.translation.source, 'none');

  const h = new Headers();
  assert.match(describeApiError(new Anthropic.AuthenticationError(401, { error: { message: 'invalid x-api-key' } }, 'x', h)), /key was rejected/);
  assert.match(describeApiError(new Anthropic.BadRequestError(400, { error: { message: 'Your credit balance is too low' } }, 'x', h)), /credit balance is too low/);
  assert.match(describeApiError(new Anthropic.RateLimitError(429, {}, 'x', h)), /Wait a minute/);
  assert.match(describeApiError(new Anthropic.APIConnectionError({ message: 'down' })), /internet connection/);
  assert.equal(describeApiError(new Error('other')), null);
});
