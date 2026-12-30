import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import {
  ACT_PASS,
  CUSTOM_ONNX_SCHEMA,
  encodeCustomOnnxWhatIfPrefix,
  extractCustomOnnxRoundSnapshots,
  GLOBAL_FEATURES,
  logitsToCandidates,
  NUM_ACTIONS,
  NUM_TILES,
  TILE_CHANNELS,
} from '../src/engines/customOnnxFeatures.ts';
import {
  DEFAULT_AI_COLORS,
  recommendCustomModelColor,
} from '../src/storage/aiColors.ts';
import {
  importZipArchive,
  parseCustomOnnxManifest,
  verifyPxrCheckpointBytes,
} from '../src/storage/modelVault.ts';
import { parseGitHubModelUrl } from '../src/storage/githubModelImport.ts';
import { resolveProxyTarget } from '../functions/api/model-proxy.ts';
import { onRequest as middlewareOnRequest } from '../functions/_middleware.ts';
import { getNanikiruWatermarkText } from '../src/ui/nanikiruShare.ts';
import { buildDemoSampleReview } from '../src/ui/onboardingModal.ts';

describe('paipu-onnx-v1 custom AI features & security', () => {
  it('encodes 4P MJAI round snapshots deterministically with legal masks', () => {
    const events = [
      {
        type: 'start_kyoku',
        bakaze: 'E',
        kyoku: 1,
        honba: 0,
        kyotaku: 0,
        oya: 0,
        dora_marker: '1m',
        scores: [25000, 25000, 25000, 25000],
        tehais: [
          ['1m', '2m', '3m', '4p', '5pr', '6p', '7s', '8s', '9s', 'E', 'E', 'P', 'C'],
          ['1p', '1p', '2p', '3p', '4p', '5p', '6p', '7p', '8p', '9p', 'S', 'W', 'N'],
          ['1s', '2s', '3s', '4s', '5s', '6s', '7s', '8s', '9s', 'F', 'F', 'C', 'C'],
          ['1m', '9m', '1p', '9p', '1s', '9s', 'E', 'S', 'W', 'N', 'P', 'F', 'C'],
        ],
      },
      { type: 'tsumo', actor: 0, pai: 'N' },
      { type: 'dahai', actor: 0, pai: 'N', tsumogiri: true },
    ];
    const snaps = extractCustomOnnxRoundSnapshots(events, [0], '4p', false);
    expect(snaps).toHaveLength(1);
    const s = snaps[0];
    expect(s.tileFeats.length).toBe(TILE_CHANNELS * NUM_TILES);
    expect(s.globalFeats.length).toBe(GLOBAL_FEATURES);
    expect(s.legalMask.length).toBe(NUM_ACTIONS);
    expect(s.actualLabel).toBe('dahai N');
    // Ch 0: 1m count = 0.25, E count = 0.5
    expect(s.tileFeats[0]).toBeCloseTo(0.25);
    expect(s.tileFeats[27]).toBeCloseTo(0.5);
    // Ch 1: red 5p indicator at tile 13
    expect(s.tileFeats[1 * NUM_TILES + 13]).toBe(1);
    // Ch 3: actual dora (next of 1m = 2m at idx 1)
    expect(s.tileFeats[3 * NUM_TILES + 1]).toBeCloseTo(0.25);
    // Ch 14: drawn tile N (idx 30)
    expect(s.tileFeats[14 * NUM_TILES + 30]).toBe(1);
    // Legal mask: N (30) and 5pr (35) must be 1, non-held 9m (8) must be 0
    expect(s.legalMask[30]).toBe(1);
    expect(s.legalMask[35]).toBe(1);
    expect(s.legalMask[8]).toBe(0);

    const wi = encodeCustomOnnxWhatIfPrefix(events.slice(0, 2), 0, '4p');
    expect(wi.legalMask[30]).toBe(1);
  });

  it('sanitizes NaN/Infinity logits and respects legal mask', () => {
    const mask = new Float32Array(NUM_ACTIONS);
    mask[0] = 1;
    mask[27] = 1;
    const raw = new Float32Array(NUM_ACTIONS);
    raw[0] = Number.NaN;
    raw[27] = 2.0;
    raw[5] = 999.0; // illegal move must be ignored
    const { candidates, bestActionIdx } = logitsToCandidates(raw, mask, 1.0);
    expect(bestActionIdx).toBe(27);
    expect(candidates).toHaveLength(2);
    expect(candidates[0].action).toBe('dahai E');
    expect(candidates[0].prob).toBeGreaterThan(0.8);
    expect(candidates.every((c) => Number.isFinite(c.prob))).toBe(true);
    expect(logitsToCandidates(raw, new Float32Array(NUM_ACTIONS)).bestActionIdx).toBe(ACT_PASS);
  });

  it('validates and sanitizes paipu-onnx-v1 manifest strictly', () => {
    const ok = parseCustomOnnxManifest(
      JSON.stringify({
        schema: CUSTOM_ONNX_SCHEMA,
        name: 'My\nTest\tBot',
        version: 'v1.0',
        mode: '4p',
        author: 'CheeseNabe',
        temperature: 1.2,
        color: '#0891B2',
      }),
    );
    expect(ok.name).toBe('My Test Bot');
    expect(ok.color).toBe('#0891b2');
    expect(ok.mode).toBe('4p');

    expect(() =>
      parseCustomOnnxManifest(JSON.stringify({ schema: 'wrong-v0', name: 'x' })),
    ).toThrow();
    expect(() =>
      parseCustomOnnxManifest(JSON.stringify({ schema: CUSTOM_ONNX_SCHEMA, name: 'x', mode: '5p' })),
    ).toThrow();
  });

  it('recommends distinct non-overlapping colors for custom models', () => {
    const builtIns = new Set([
      DEFAULT_AI_COLORS.prism,
      DEFAULT_AI_COLORS.pxr,
      DEFAULT_AI_COLORS.miaiB,
      DEFAULT_AI_COLORS.miaiA,
      DEFAULT_AI_COLORS.miaiC,
      DEFAULT_AI_COLORS.miaiH,
      DEFAULT_AI_COLORS.miaiPink,
    ]);
    const c1 = recommendCustomModelColor([]);
    expect(/^#[0-9a-f]{6}$/.test(c1)).toBe(true);
    expect(builtIns.has(c1)).toBe(false);

    const c2 = recommendCustomModelColor([c1], c1);
    expect(c2).not.toBe(c1);
    expect(builtIns.has(c2)).toBe(false);
  });
});

describe('smart ZIP & PxR checkpoint whitelist verification', () => {
  it('accepts valid PxR state_dict keys and rejects incompatible PyTorch checkpoints', () => {
    const enc = new TextEncoder();
    const validPxrZip = zipSync({
      'archive/data.pkl': enc.encode('rd.a_q.weight\nrd.a_kv.weight\nrd.px.weight\n'),
    });
    expect(() => verifyPxrCheckpointBytes(validPxrZip)).not.toThrow();

    const otherTorchZip = zipSync({
      'archive/data.pkl': enc.encode('conv1.weight\nfc1.weight\nfc2.bias\n'),
    });
    expect(() => verifyPxrCheckpointBytes(otherTorchZip)).toThrow(/PxR/);
  });

  it('reports actual filenames inside unsupported ZIPs instead of empty list', async () => {
    const enc = new TextEncoder();
    const badZip = zipSync({
      'readme.txt': enc.encode('hello'),
      'notes.md': enc.encode('world'),
    });
    await expect(importZipArchive(badZip, 'sample.zip')).rejects.toThrow(/readme\.txt/);
  });
});

describe('GitHub model URL parser & strict proxy allowlist', () => {
  it('parses owner/repo, full repo URL, release tag URL, and asset download URL', () => {
    expect(parseGitHubModelUrl('nanomena/mikiri').fullRepo).toBe('nanomena/mikiri');
    const tagRes = parseGitHubModelUrl('https://github.com/nanomena/mikiri/releases/tag/v2612');
    expect(tagRes.fullRepo).toBe('nanomena/mikiri');
    expect(tagRes.tag).toBe('v2612');
    const dlRes = parseGitHubModelUrl(
      'https://github.com/ShintaroMinami/pxr-mahjong/releases/download/models/pxr_7M_v1.1.pt',
    );
    expect(dlRes.directFileName).toBe('pxr_7M_v1.1.pt');
    expect(() => parseGitHubModelUrl('https://evil.example.com/owner/repo')).toThrow();
  });

  it('enforces strict repo allowlist & blocks traversal in model-proxy', () => {
    const ok1 = resolveProxyTarget(new URLSearchParams('id=miai-4p-2613'));
    expect(ok1?.fileName).toBe('riichi-4p-2613.safetensors');

    const ok2 = resolveProxyTarget(
      new URLSearchParams('repo=nanomena/mikiri&tag=v2612&file=riichi-4p-2612.safetensors'),
    );
    expect(ok2?.url).toBe(
      'https://github.com/nanomena/mikiri/releases/download/v2612/riichi-4p-2612.safetensors',
    );

    expect(
      resolveProxyTarget(new URLSearchParams('repo=random/evil&tag=v1&file=model.safetensors')),
    ).toBeNull();
    expect(
      resolveProxyTarget(new URLSearchParams('repo=nanomena/mikiri&tag=v2612&file=../../secret.zip')),
    ).toBeNull();
    expect(
      resolveProxyTarget(new URLSearchParams('repo=nanomena/mikiri&tag=v2612&file=installer.exe')),
    ).toBeNull();
  });
});

describe('Cloudflare middleware legal & store verification paths', () => {
  const mkCtx = (path: string, ua: string) => ({
    request: new Request(`https://example.test${path}`, {
      headers: ua ? { 'user-agent': ua } : {},
    }),
    next: async () => new Response('<html>ok</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
  });

  it('allows Googlebot, Applebot, and empty UA on legal, sitemap, and .well-known paths', async () => {
    for (const p of ['/privacy/', '/privacy', '/terms/', '/support/', '/delete-account/', '/sitemap.xml', '/.well-known/security.txt']) {
      for (const ua of ['Googlebot/2.1', 'Applebot/0.1', 'curl/8.0', '']) {
        const res = await middlewareOnRequest(mkCtx(p, ua));
        expect(res.status, `${p} with UA=${ua}`).toBe(200);
      }
    }
  });

  it('allows major search engines on SPA root with wide OG card while blocking AI scrapers', async () => {
    const gRes = await middlewareOnRequest(mkCtx('/', 'Googlebot/2.1'));
    expect(gRes.status).toBe(200);
    const html = await gRes.text();
    expect(html).toContain('/og-card.png');
    expect(html).toContain('summary_large_image');

    const aiRes = await middlewareOnRequest(mkCtx('/', 'GPTBot/1.0'));
    expect(aiRes.status).toBe(403);
  });
});

describe('official service UX helpers (watermark & demo review)', () => {
  it('formats bottom-right Nanikiru watermark cleanly', () => {
    const wm = getNanikiruWatermarkText();
    expect(wm).toBe('paipu-review · paipu-review.cnabe.stream');
  });

  it('builds a valid 4P sample demo review with decisions and summaries', () => {
    const demo = buildDemoSampleReview();
    expect(demo.mode).toBe('4p');
    expect(demo.rounds.length).toBe(1);
    expect(demo.rounds[0].decisions.length).toBeGreaterThanOrEqual(3);
    expect(demo.seat_summaries?.[0]?.decisions).toBeGreaterThanOrEqual(3);
  });
});
