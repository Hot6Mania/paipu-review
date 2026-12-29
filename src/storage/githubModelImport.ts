/**
 * Open-source GitHub repository / release URL explorer & importer for local models.
 *
 * Security model:
 *  - Only queries the official GitHub REST API (`api.github.com`) for public releases.
 *  - Web browser one-click proxy downloads are strictly restricted to allowlisted
 *    open-source mahjong repositories (`functions/api/model-proxy.ts`) to prevent SSRF/open-proxy abuse.
 *  - Non-allowlisted public repos still list discovered model assets with direct GitHub download links
 *    (or direct download on native desktop/Android apps where CORS is not blocking).
 */

import type { StoredModelMeta } from '../engines/types.ts';
import { getSavedConvertApiUrl } from '../parsers/convertClient.ts';
import { MAX_MODEL_UPLOAD_BYTES } from '../parsers/sanitize.ts';
import { isNativeApp } from '../native/androidBridge.ts';
import { importAnyModelFiles } from './modelVault.ts';

export const PROXY_ALLOWLISTED_REPOS = new Set<string>([
  'nanomena/mikiri',
  'koutachan/epsilon',
  'shintarominami/pxr-mahjong',
  'nikmomo/mahjong-yolo',
]);

export interface ParsedGitHubTarget {
  owner: string;
  repo: string;
  fullRepo: string;
  tag?: string;
  directFileName?: string;
  directDownloadUrl?: string;
}

export interface DiscoveredGitHubAsset {
  repo: string;
  tag: string;
  name: string;
  sizeBytes: number;
  downloadUrl: string;
  releaseUrl: string;
  publishedAt: string;
  engineHint: 'miai' | 'prism' | 'pxr' | 'custom' | 'unknown';
  canOneClickInstall: boolean;
}

const OWNER_REPO_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const TAG_RE = /^[A-Za-z0-9._+-]{1,128}$/;
const MODEL_EXT_RE = /\.(safetensors|mikiri|zip|pt|pth|onnx)$/i;
/** Exclude obvious non-model platform binaries from release asset lists. */
const NON_MODEL_ZIP_RE = /(?:win|linux|mac|darwin|macos|android|ios|x64|x86_64|arm64|amd64|setup|installer|portable|source|src|bin|cli|server)/i;

export function parseGitHubModelUrl(rawInput: string): ParsedGitHubTarget {
  const input = String(rawInput || '').trim();
  if (!input) {
    throw new Error('GitHub 저장소 또는 릴리스 URL을 입력해 주세요. (예: nanomena/mikiri)');
  }

  // Short form: `owner/repo`
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input)) {
    const [owner, repoRaw] = input.split('/');
    const repo = repoRaw.replace(/\.git$/i, '');
    return { owner, repo, fullRepo: `${owner}/${repo}` };
  }

  let u: URL;
  try {
    u = new URL(input.startsWith('http://') || input.startsWith('https://') ? input : `https://${input}`);
  } catch {
    throw new Error('유효한 GitHub URL 형식이 아닙니다.');
  }

  const host = u.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    throw new Error('현재는 github.com 저장소 또는 릴리스 URL만 지원합니다.');
  }
  if (u.username || u.password || u.port) {
    throw new Error('허용되지 않은 URL 형식입니다.');
  }

  const parts = u.pathname.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error('GitHub 저장소 주소(owner/repo)를 포함해 주세요.');
  }
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!OWNER_REPO_RE.test(owner) || !OWNER_REPO_RE.test(repo)) {
    throw new Error('저장소 이름 형식이 올바르지 않습니다.');
  }

  const out: ParsedGitHubTarget = { owner, repo, fullRepo: `${owner}/${repo}` };

  // `/owner/repo/releases/tag/<tag>`
  if (parts[2] === 'releases' && parts[3] === 'tag' && parts[4] && TAG_RE.test(parts[4])) {
    out.tag = parts[4];
  }
  // `/owner/repo/releases/download/<tag>/<file>`
  if (
    parts[2] === 'releases' &&
    parts[3] === 'download' &&
    parts[4] &&
    parts[5] &&
    TAG_RE.test(parts[4]) &&
    !parts[5].includes('..')
  ) {
    out.tag = parts[4];
    out.directFileName = decodeURIComponent(parts[5]);
    out.directDownloadUrl = `https://github.com/${owner}/${repo}/releases/download/${parts[4]}/${encodeURIComponent(out.directFileName)}`;
  }

  return out;
}

function inferEngineHint(fileName: string, repoLow: string): DiscoveredGitHubAsset['engineHint'] {
  const low = fileName.toLowerCase();
  if (low.endsWith('.safetensors') || low.endsWith('.mikiri')) return 'miai';
  if (low.endsWith('.pt') || low.endsWith('.pth')) return 'pxr';
  if (low.endsWith('.onnx')) return 'custom';
  if (low.endsWith('.zip')) {
    if (low.includes('prism') || repoLow.includes('epsilon')) return 'prism';
    if (low.includes('onnx') || low.includes('paipu')) return 'custom';
    return 'unknown';
  }
  return 'unknown';
}

function isLikelyModelAsset(name: string, sizeBytes: number): boolean {
  if (!MODEL_EXT_RE.test(name)) return false;
  if (sizeBytes <= 0 || sizeBytes > MAX_MODEL_UPLOAD_BYTES) return false;
  if (name.toLowerCase().endsWith('.zip') && NON_MODEL_ZIP_RE.test(name) && !/prism|model|onnx|paipu|miai|pxr/i.test(name)) {
    return false;
  }
  return true;
}

interface GhReleaseResp {
  tag_name?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: Array<{
    name?: string;
    size?: number;
    browser_download_url?: string;
  }>;
}

/**
 * Fetches public GitHub releases for the given repo/release URL and returns
 * filtered candidate model assets.
 */
export async function discoverGitHubReleaseModels(rawInput: string): Promise<{
  target: ParsedGitHubTarget;
  assets: DiscoveredGitHubAsset[];
  proxyAllowed: boolean;
}> {
  const target = parseGitHubModelUrl(rawInput);
  const repoLow = target.fullRepo.toLowerCase();
  const proxyAllowed = PROXY_ALLOWLISTED_REPOS.has(repoLow);
  const canDirectInstall = proxyAllowed || isNativeApp();

  if (target.directDownloadUrl && target.directFileName && target.tag) {
    return {
      target,
      proxyAllowed,
      assets: [
        {
          repo: target.fullRepo,
          tag: target.tag,
          name: target.directFileName,
          sizeBytes: 0,
          downloadUrl: target.directDownloadUrl,
          releaseUrl: `https://github.com/${target.fullRepo}/releases/tag/${target.tag}`,
          publishedAt: '',
          engineHint: inferEngineHint(target.directFileName, repoLow),
          canOneClickInstall: canDirectInstall,
        },
      ],
    };
  }

  const endpoint = target.tag
    ? `https://api.github.com/repos/${target.owner}/${target.repo}/releases/tags/${encodeURIComponent(target.tag)}`
    : `https://api.github.com/repos/${target.owner}/${target.repo}/releases?per_page=15`;

  const resp = await fetch(endpoint, {
    headers: { Accept: 'application/vnd.github+json' },
    cache: 'no-store',
  });
  if (resp.status === 404) {
    throw new Error(`저장소 또는 릴리스를 찾을 수 없습니다: ${target.fullRepo}`);
  }
  if (resp.status === 403) {
    throw new Error('GitHub API 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.');
  }
  if (!resp.ok) {
    throw new Error(`GitHub 릴리스 조회 실패 (HTTP ${resp.status})`);
  }

  const rawJson = (await resp.json()) as GhReleaseResp | GhReleaseResp[];
  const list = Array.isArray(rawJson) ? rawJson : [rawJson];

  const assets: DiscoveredGitHubAsset[] = [];
  for (const rel of list) {
    if (!rel || rel.draft) continue;
    const tag = String(rel.tag_name || '').trim();
    if (!tag || !TAG_RE.test(tag)) continue;
    for (const a of rel.assets || []) {
      const name = String(a.name || '').trim();
      const size = Number(a.size || 0);
      const url = String(a.browser_download_url || '').trim();
      if (!name || !url || !isLikelyModelAsset(name, size)) continue;
      assets.push({
        repo: target.fullRepo,
        tag,
        name,
        sizeBytes: size,
        downloadUrl: url,
        releaseUrl: String(rel.html_url || `https://github.com/${target.fullRepo}/releases/tag/${tag}`),
        publishedAt: String(rel.published_at || ''),
        engineHint: inferEngineHint(name, repoLow),
        canOneClickInstall: canDirectInstall,
      });
    }
  }

  return { target, assets, proxyAllowed };
}

/**
 * Downloads a discovered GitHub release asset (via strict `/api/model-proxy` allowlist
 * on web or direct fetch on native apps) and runs `importAnyModelFiles` verification.
 */
export async function downloadAndImportGitHubAsset(
  asset: DiscoveredGitHubAsset,
  onProgress?: (loaded: number, total: number) => void,
): Promise<StoredModelMeta[]> {
  const repoLow = asset.repo.toLowerCase();
  const proxyAllowed = PROXY_ALLOWLISTED_REPOS.has(repoLow);

  const fetchCandidates: string[] = [];
  if (proxyAllowed) {
    const qs = `repo=${encodeURIComponent(repoLow)}&tag=${encodeURIComponent(asset.tag)}&file=${encodeURIComponent(asset.name)}`;
    fetchCandidates.push(`/api/model-proxy?${qs}`);
    const apiBase = getSavedConvertApiUrl();
    if (apiBase) fetchCandidates.push(`${apiBase}/api/model-proxy?${qs}`);
  }
  if (isNativeApp()) {
    fetchCandidates.push(asset.downloadUrl);
  }

  if (fetchCandidates.length === 0) {
    throw new Error(
      '외부 저장소 파일은 브라우저 보안 정책상 직접 받아서 아래 드롭존에 올려주세요.',
    );
  }

  let resp: Response | null = null;
  let lastErr = '다운로드 실패';
  for (const url of fetchCandidates) {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (r.ok && r.body) {
        resp = r;
        break;
      }
      lastErr = `HTTP ${r.status}`;
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
  }
  if (!resp || !resp.body) {
    throw new Error(`모델 다운로드에 실패했습니다 (${lastErr}).`);
  }

  const total = Number(resp.headers.get('content-length') || asset.sizeBytes || 0);
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      if (loaded > MAX_MODEL_UPLOAD_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('다운로드 용량이 최대 한도(256MB)를 초과했습니다.');
      }
      chunks.push(value);
      onProgress?.(loaded, total);
    }
  }

  const merged = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }

  const file = new File([merged], asset.name, { type: 'application/octet-stream' });
  return importAnyModelFiles([file]);
}
