import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { unzipSync } from 'fflate';
import { limitedBody, onRequest as proxy } from '../functions/api/model-proxy.ts';
import { onRequest as middleware } from '../functions/_middleware.ts';
import { initDesktopBridge, matchesApiUrl } from '../src/native/desktopBridge.ts';
import { normalizeLegacyBookmark, readBoundedJson, sanitizeImportedReview, validBookmark, validateEvents } from '../src/parsers/sanitize.ts';
import { adaptRoundEventsForEngine } from '../src/engines/holoRules.ts';
import { convertTenhouJsonToMjai } from '../src/parsers/tenhouToMjai.ts';
import { detectPlayerCountFromEvents } from '../src/parsers/mjai.ts';
import { parseReviewIds, releaseHref } from '../src/ui/uiUtils.ts';
import { removeLocalBookmarkById } from '../src/storage/bookmarks.ts';
import { toggleLocalBookmark } from '../src/ui/viewerBridge.ts';
import { parseMikiriPackage } from '../src/engines/mikiri/safetensors.ts';
import { detectPrismMode, sha256Hex } from '../src/storage/modelVault.ts';
import { OFFICIAL_MODEL_CATALOG } from '../src/storage/modelCatalog.ts';

const read = (path: string) => readFileSync(path, 'utf8');
const origin = 'https://app.example.test';
const model = (query = 'id=prism-4p-v760', method = 'GET') =>
  proxy({ request: new Request(origin + '/api/model-proxy?' + query, { method }) });
afterEach(() => vi.unstubAllGlobals());

describe('Pages model service and headers', () => {
  it('rejects ambiguous identifiers and unsupported methods before network access', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect((await model('id=unknown')).status).toBe(404);
    expect((await model('id=prism-4p-v760&id=unknown')).status).toBe(404);
    expect((await model(undefined, 'POST')).status).toBe(405);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('checks every redirect, masks upstream details, and allows known release assets', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.redirect('https://unlisted.example.test/other'))
      .mockResolvedValueOnce(Response.redirect('https://release-assets.githubusercontent.com/model'))
      .mockResolvedValueOnce(new Response('abc', { headers: { 'Content-Length': '3' } }));
    vi.stubGlobal('fetch', fetch);
    const first = await model();
    expect(first.status).toBe(502);
    expect(await first.text()).not.toContain('unlisted');
    expect(fetch).toHaveBeenCalledTimes(1);
    const ok = await model();
    expect(await ok.text()).toBe('abc');
    expect(ok.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(fetch.mock.calls.every(([, init]) => init.redirect === 'manual')).toBe(true);
  });

  it('enforces the streamed limit even without a size header and rejects truncation', async () => {
    const stream = (expected: number | null, max: number) =>
      new Response(limitedBody(new Response('abc').body!, expected, max)).text();
    await expect(stream(null, 3)).resolves.toBe('abc');
    await expect(stream(null, 2)).rejects.toThrow();
    await expect(stream(4, 4)).rejects.toThrow();
    await expect(readBoundedJson(new Response('{"a":1}'), 6)).rejects.toThrow();
    await expect(readBoundedJson(new Response('{"a":1}'), 7)).resolves.toEqual({ a: 1 });
  });

  it('uses one HTML policy for static and middleware pages and a separate preview policy', async () => {
    const policy = read('public/_headers').match(/Content-Security-Policy: (.*)/)![1].trim();
    const page = (ua: string) => middleware({
      request: new Request(origin, { headers: { 'User-Agent': ua } }),
      next: async () => new Response('index', { headers: { 'Content-Type': 'text/html' } }),
    });
    expect((await page('Mozilla/5.0')).headers.get('Content-Security-Policy')).toBe(policy);
    const preview = await page('Discordbot/2.0');
    expect(preview.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
    expect(preview.headers.get('Cache-Control')).toBe('no-store');
    const tauri = JSON.parse(read('desktop/src-tauri/tauri.conf.json')).app.security.csp;
    for (const csp of [tauri, policy]) {
      expect(csp.match(/script-src [^;]+/)[0]).not.toContain("'unsafe-inline'");
      expect(csp).toContain("script-src-attr 'none'");
    }
    expect(read('index.html')).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
  });
});

describe('renderer data and event boundaries', () => {
  it('keeps unknown labels as text and confines tile ids to the catalog', () => {
    const context = { window: { HoloPortal: {}, addEventListener: vi.fn() }, document: { addEventListener: vi.fn() } };
    for (const f of ['tiles', 'ai']) runInNewContext(read(`public/portal/${f}.js`), context);
    const { tiles, ai } = context.window.HoloPortal as Record<string, Record<string, (s: string) => string>>;
    const label = 'A & B "2026"';
    for (const render of [ai.renderActionToken, ai.renderModelPill]) {
      const html = render(label);
      expect(html).not.toContain(label);
      expect(html).toContain('&amp;');
    }
    expect(tiles.normalizeTileCode('5mr')).toBe('0m');
    expect(tiles.normalizeTileCode(label)).toBe('?');
    expect(tiles.renderTileElement(label)).not.toContain(label);
  });

  it('round-trips ids with commas and checks release paths and versions', () => {
    const rows = [{ id: 'game,1' }, { id: 'game2' }];
    expect(parseReviewIds(JSON.stringify(['game,1']), rows)).toEqual(['game,1']);
    expect(parseReviewIds(JSON.stringify(['game2', 'game2']), rows)).toEqual([]);
    expect(parseReviewIds(JSON.stringify(['other']), rows)).toEqual([]);
    const base = 'https://github.com/Hot6Mania/paipu-review/releases';
    const win = base + '/download/win-v1.0.5/paipu-review-setup-win-v1.0.5.exe';
    const mac = base + '/download/win-v1.0.5/paipu-review-macos-v1.0.5-universal.dmg';
    const linux = base + '/download/win-v1.0.5/paipu-review-linux-v1.0.5-x86_64.AppImage';
    const linuxArm = base + '/download/linux-v1.0.5/paipu-review-linux-v1.0.5-aarch64.deb';
    const apk = base + '/download/v1.10.11/paipu-review-v1.10.11.apk';
    expect(releaseHref(win, 'windows')).toBe(win);
    expect(releaseHref(mac, 'macos')).toBe(mac);
    expect(releaseHref(linux, 'linux')).toBe(linux);
    expect(releaseHref(linuxArm, 'linux')).toBe(linuxArm);
    expect(releaseHref(apk, 'android')).toBe(apk);
    expect(releaseHref(win.replace('win-v1.0.5/', 'win-v1.0.4/'), 'windows')).toBe(base);
    expect(releaseHref(mac.replace('win-v1.0.5/', 'mac-v1.0.4/'), 'macos')).toBe(base);
    expect(releaseHref(linux.replace('.AppImage', '.sh'), 'linux')).toBe(base);
    expect(releaseHref(apk + '?other', 'android')).toBe(base + '/latest');
  });

  it('preserves a legacy snapshot and separates removal from failure', () => {
    const hand = '1m 2m 3m 1p 2p 3p 1s 2s 3s E E N N P P'.split(' ');
    const old = { id: 'b', paipu_id: 'g', round_idx: 0, step_idx: 1, seat_id: 1, snapshot: { hand, drawn: 'P' } };
    const fixed = normalizeLegacyBookmark(old);
    expect(fixed.snapshot.hand).toHaveLength(14);
    expect(old.snapshot.hand).toHaveLength(15);
    expect(validBookmark(fixed)).toBe(true);
    let saved = '';
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_k: string, v: string) => { saved = v; } });
    expect(toggleLocalBookmark(fixed)).toBe('saved');
    expect(toggleLocalBookmark(fixed)).toBe('removed');
    saved = 'invalid';
    expect(toggleLocalBookmark(fixed)).toBe('error');
    expect(saved).toBe('invalid');
  });

  it('only reports a bookmark removal after a single valid item was persisted', () => {
    const item = { id: 'b', paipu_id: 'g', round_idx: 0, step_idx: 1, seat_id: 1 };
    const other = { ...item, id: 'other', step_idx: 2 };
    let saved = '';
    const write = vi.fn((_k: string, text: string) => { saved = text; });
    const onChange = vi.fn();
    vi.stubGlobal('window', new EventTarget());
    window.addEventListener('pr-bookmarks-changed', onChange);
    vi.stubGlobal('localStorage', { getItem: () => saved, setItem: write });
    for (const list of [[item, null], [item, item], [other], [{ ...item, scope: 'game' }]]) {
      saved = JSON.stringify(list);
      expect(removeLocalBookmarkById('b')).toBe(false);
      expect(saved).toBe(JSON.stringify(list));
    }
    expect(write).not.toHaveBeenCalled();
    saved = JSON.stringify([item, other]);
    write.mockImplementationOnce(() => { throw new Error('quota'); });
    expect(removeLocalBookmarkById('b')).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
    expect(removeLocalBookmarkById('b')).toBe(true);
    expect(JSON.parse(saved)).toEqual([other]);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('checks optional numeric details and keeps a valid V1 summary', () => {
    const decision = { seat: 0, turn: 1, step_idx: 1, actual: 'E', best: 'E', prob: 0.9 };
    const review = { schema_version: 1, paipu_id: 'A & B', model_version: 'miai',
      rounds: [{ events: [], decisions: [decision] }], seat_summaries: { 0: { seat_id: 0, rating: 2, grade: 'A' } } };
    expect(sanitizeImportedReview(review)?.seat_summaries?.[0].grade).toBe('A');
    for (const extra of [{ prob: '90%' }, { trigger_actor: 4 }, { context: { drawn: 'unknown' } },
      { candidates: [{ action: 'E', prob: Infinity }] }]) {
      expect(() => sanitizeImportedReview({ ...review, rounds: [{ events: [], decisions: [{ ...decision, ...extra }] }] })).toThrow();
    }
    expect(() => sanitizeImportedReview({ ...review, seat_summaries: { 0: { rating: 'high' } } })).toThrow();
  });

  it('preserves custom-rule events while bounding displayed dora and accepting terminal hidden hands', () => {
    const dora = ['1m', '2m', '3m', '4m', '5m', '6m'];
    const decision = { seat: 0, turn: 1, step_idx: 1, actual: 'E', best: 'E', context: { dora } };
    const events = [{ type: 'ryukyoku', tehais: [[], null, null, null] }];
    const result = sanitizeImportedReview({ schema_version: 1, model_version: 'miai', mode: '4p',
      rounds: [{ dora_markers: dora, events, decisions: [decision] }] });
    expect(result?.rounds[0].dora_markers).toHaveLength(5);
    expect(result?.rounds[0].decisions[0].context?.dora).toHaveLength(5);
    expect(result?.rounds[0].events).toEqual(events);
    const adapted = adaptRoundEventsForEngine([{ type: 'start_kyoku' }, ...result!.rounds[0].events], 3);
    expect(adapted.events[0].bakaze).toBe('E');
    expect(adapted.events[1].tehais).toEqual([[], [], []]);
    expect(events[0].tehais).toEqual([[], null, null, null]);
    expect(dora).toHaveLength(6);
    expect(() => validateEvents([{ type: 'start_kyoku', tehais: [null] }], 4)).toThrow();
  });

  it('checks Tenhou seat arrays before reconstructing rounds', () => {
    const row = Array.from({ length: 17 }, () => [] as unknown[]);
    row[5] = Array(257).fill(11);
    row[8] = Array(256).fill(11);
    expect(() => convertTenhouJsonToMjai({ log: [row] })).toThrow(/좌석별/);
    expect(() => convertTenhouJsonToMjai({ log: [null] })).toThrow(/국 데이터/);
  });

  it('keeps a concealed fourth player and recognizes a padded three-player log', () => {
    const start = { type: 'start_kyoku', tehais: Array.from({ length: 4 }, () => Array(13).fill('?')) };
    expect(detectPlayerCountFromEvents([{ ...start, scores: [25000, 25000, 25000, 25000] }])).toBe(4);
    expect(detectPlayerCountFromEvents([{ ...start, scores: [35000, 35000, 35000, 0] }])).toBe(3);
    expect(detectPlayerCountFromEvents([start, { type: 'tsumo', actor: 3, pai: '?' }])).toBe(4);
  });

  it('checks seats, meld shapes and per-round limits before processing', () => {
    expect(() => validateEvents([{ type: 'dahai', actor: 3, pai: 'E' }], 3)).toThrow();
    expect(() => validateEvents([{ type: 'chi', pai: '2p', consumed: ['1p', '3p'] }], 4)).not.toThrow();
    expect(() => validateEvents([{ type: 'chi', pai: '2p', consumed: ['1s', '3p'] }], 4)).toThrow();
    expect(() => validateEvents(Array(65).fill({ type: 'start_kyoku' }), 4)).toThrow();
    expect(() => validateEvents([{ type: 'start_kyoku' }, ...Array(1200).fill({ type: 'none' })], 4)).toThrow();
  });
});

it('never retries a native write via WebView and constructs empty 204 responses', async () => {
  const base = 'https://sync.example.test/team';
  const url = base + '/api/sync/state';
  expect(matchesApiUrl(new URL(url), base)).toBe(true);
  expect(matchesApiUrl(new URL(origin + '/api/sync/state'), base)).toBe(false);
  expect(matchesApiUrl(new URL(base + 's/api/sync'), base)).toBe(false);
  const fallback = vi.fn();
  const relay = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ status: 204 });
  const invoke = async (cmd: string) => cmd === 'desktop_http_fetch' ? relay() : undefined;
  vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'pr_convert_api_url' ? base : null });
  vi.stubGlobal('window', { location: { origin }, fetch: fallback, __TAURI_INTERNALS__: { invoke } });
  await initDesktopBridge();
  await expect(window.fetch(url, { method: 'PUT', body: '{}' })).rejects.toThrow('offline');
  const success = await window.fetch(url, { method: 'PUT', body: '{}' });
  expect(success.status).toBe(204);
  expect(success.body).toBeNull();
  expect(fallback).not.toHaveBeenCalled();
});

const dir = process.env.PAIPU_MODEL_DIR;
it.skipIf(!dir)('validates six local official downloads without network access', async () => {
  for (const model of OFFICIAL_MODEL_CATALOG) {
    const bytes = readFileSync(join(dir!, model.fileName));
    expect(bytes.length).toBe(model.sizeBytes);
    expect(await sha256Hex(bytes)).toBe(model.sha256);
    if (model.fileName.endsWith('.safetensors')) {
      expect(parseMikiriPackage(bytes).tensors.size).toBe(176);
    } else if (model.fileName.endsWith('.zip')) {
      const weights = unzipSync(bytes, { filter: f => f.name.endsWith('weights.bin') });
      expect(await sha256Hex(Object.values(weights)[0])).toBe(model.weightsSha256);
      const data = unzipSync(bytes, { filter: f => f.name.endsWith('model.json') });
      const config = JSON.parse(new TextDecoder().decode(Object.values(data)[0]));
      expect(detectPrismMode(config)).toBe(model.mode);
      expect(() => detectPrismMode({ ...config, shape: { ...config.shape, depth: 1 } })).toThrow();
    }
  }
}, 30_000);
