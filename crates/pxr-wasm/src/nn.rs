//! Pure-Rust SIMD128 forward pass for `ShintaroMinami/pxr-mahjong` (`pxr_7M_v1.2.pt`).
//! Implements both `Reader` (incremental event loop + 2 ReadLayers + auxiliary cnt/ten/wait heads)
//! and `Policy` (2 hand blocks + 4 full 175-token blocks with last-layer nq=35 + transition/call heads).

use std::collections::HashMap;

use crate::pt_loader::Tensor;
use crate::pxr::play::sched::{NMAX, Step};

pub const TILES: usize = 34;
pub const SEATS: usize = 4;
pub const KT: usize = SEATS * TILES; // 136
pub const N_SLOTS: usize = 37;
pub const N_REACT: usize = 10;
pub const N_CALL: usize = 8;
pub const N_TOK: usize = TILES + 1 + SEATS * (TILES + 1); // 175
pub const N_ACTIONS: usize = 121;
pub const EMPTY: usize = 42;
pub const REL_BUCKETS: usize = 43;
pub const RECENCY_BUCKETS: usize = 13;
pub const NEG: f32 = -1e4;

pub const D_RD: usize = 128;
pub const DL_RD: usize = 32;
pub const DP_RD: usize = 128;
pub const H_RD: usize = 4;
pub const DH_RD: usize = 32;
pub const FFN_RD: usize = 384;

pub const D_POL: usize = 256;
pub const H_POL: usize = 8;
pub const DH_POL: usize = 32;
pub const FFN_POL: usize = 704;

const ORDER_EDGES: [usize; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 48];
const SLOT_KINDS: [usize; 37] = [
    0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    26, 27, 28, 29, 30, 31, 32, 33, 4, 13, 22,
];

// ---- SIMD128 / fast f32 math primitives ----

#[inline(always)]
fn dot_f32(a: &[f32], b: &[f32]) -> f32 {
    debug_assert_eq!(a.len(), b.len());
    let n = a.len();
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let mut s0 = f32x4_splat(0.0);
        let mut s1 = f32x4_splat(0.0);
        let mut s2 = f32x4_splat(0.0);
        let mut s3 = f32x4_splat(0.0);
        let mut i = 0usize;
        let ap = a.as_ptr();
        let bp = b.as_ptr();
        unsafe {
            while i + 16 <= n {
                s0 = f32x4_add(s0, f32x4_mul(v128_load(ap.add(i) as *const v128), v128_load(bp.add(i) as *const v128)));
                s1 = f32x4_add(s1, f32x4_mul(v128_load(ap.add(i + 4) as *const v128), v128_load(bp.add(i + 4) as *const v128)));
                s2 = f32x4_add(s2, f32x4_mul(v128_load(ap.add(i + 8) as *const v128), v128_load(bp.add(i + 8) as *const v128)));
                s3 = f32x4_add(s3, f32x4_mul(v128_load(ap.add(i + 12) as *const v128), v128_load(bp.add(i + 12) as *const v128)));
                i += 16;
            }
            while i + 4 <= n {
                s0 = f32x4_add(s0, f32x4_mul(v128_load(ap.add(i) as *const v128), v128_load(bp.add(i) as *const v128)));
                i += 4;
            }
        }
        let s01 = f32x4_add(s0, s1);
        let s23 = f32x4_add(s2, s3);
        let s = f32x4_add(s01, s23);
        let mut acc = f32x4_extract_lane::<0>(s)
            + f32x4_extract_lane::<1>(s)
            + f32x4_extract_lane::<2>(s)
            + f32x4_extract_lane::<3>(s);
        while i < n {
            acc += a[i] * b[i];
            i += 1;
        }
        return acc;
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut s0 = 0.0f32;
        let mut s1 = 0.0f32;
        let mut s2 = 0.0f32;
        let mut s3 = 0.0f32;
        let mut i = 0usize;
        while i + 4 <= n {
            s0 += a[i] * b[i];
            s1 += a[i + 1] * b[i + 1];
            s2 += a[i + 2] * b[i + 2];
            s3 += a[i + 3] * b[i + 3];
            i += 4;
        }
        let mut acc = (s0 + s1) + (s2 + s3);
        while i < n {
            acc += a[i] * b[i];
            i += 1;
        }
        acc
    }
}

#[inline(always)]
fn axpy_f32(dst: &mut [f32], src: &[f32], scale: f32) {
    let n = dst.len();
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let vs = f32x4_splat(scale);
        let mut i = 0usize;
        let dp = dst.as_mut_ptr();
        let sp = src.as_ptr();
        unsafe {
            while i + 8 <= n {
                let d0 = v128_load(dp.add(i) as *const v128);
                let s0 = v128_load(sp.add(i) as *const v128);
                v128_store(dp.add(i) as *mut v128, f32x4_add(d0, f32x4_mul(s0, vs)));
                let d1 = v128_load(dp.add(i + 4) as *const v128);
                let s1 = v128_load(sp.add(i + 4) as *const v128);
                v128_store(dp.add(i + 4) as *mut v128, f32x4_add(d1, f32x4_mul(s1, vs)));
                i += 8;
            }
            while i + 4 <= n {
                let d0 = v128_load(dp.add(i) as *const v128);
                let s0 = v128_load(sp.add(i) as *const v128);
                v128_store(dp.add(i) as *mut v128, f32x4_add(d0, f32x4_mul(s0, vs)));
                i += 4;
            }
        }
        while i < n {
            dst[i] += src[i] * scale;
            i += 1;
        }
        return;
    }
    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        for i in 0..n {
            dst[i] += src[i] * scale;
        }
    }
}

/// `out[t, o] = bias[o] + dot(x[t], w[o])` where `x` is `[T, in_d]`, `w` is `[out_d, in_d]`.
fn linear_batch(x: &[f32], t_len: usize, in_d: usize, w: &[f32], bias: Option<&[f32]>, out_d: usize, out: &mut [f32]) {
    debug_assert_eq!(x.len(), t_len * in_d);
    debug_assert_eq!(w.len(), out_d * in_d);
    debug_assert_eq!(out.len(), t_len * out_d);
    for t in 0..t_len {
        let xr = &x[t * in_d..(t + 1) * in_d];
        let or = &mut out[t * out_d..(t + 1) * out_d];
        if let Some(b) = bias {
            for o in 0..out_d {
                or[o] = b[o] + dot_f32(xr, &w[o * in_d..(o + 1) * in_d]);
            }
        } else {
            for o in 0..out_d {
                or[o] = dot_f32(xr, &w[o * in_d..(o + 1) * in_d]);
            }
        }
    }
}

fn linear_vec(x: &[f32], w: &[f32], bias: Option<&[f32]>, out: &mut [f32]) {
    let in_d = x.len();
    let out_d = out.len();
    if let Some(b) = bias {
        for o in 0..out_d {
            out[o] = b[o] + dot_f32(x, &w[o * in_d..(o + 1) * in_d]);
        }
    } else {
        for o in 0..out_d {
            out[o] = dot_f32(x, &w[o * in_d..(o + 1) * in_d]);
        }
    }
}

fn add_linear_vec(x: &[f32], w: &[f32], out: &mut [f32]) {
    let in_d = x.len();
    let out_d = out.len();
    for o in 0..out_d {
        out[o] += dot_f32(x, &w[o * in_d..(o + 1) * in_d]);
    }
}

#[inline(always)]
fn add_slice(dst: &mut [f32], src: &[f32]) {
    for (d, &s) in dst.iter_mut().zip(src.iter()) {
        *d += s;
    }
}

#[inline(always)]
fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

#[inline(always)]
fn silu(x: f32) -> f32 {
    x * sigmoid(x)
}

/// High-precision erf approximation (Abramowitz & Stegun 7.1.26, max error < 1.5e-7).
#[inline(always)]
fn erff_approx(x: f32) -> f32 {
    let sign = if x < 0.0 { -1.0f32 } else { 1.0f32 };
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    sign * (1.0 - poly * (-ax * ax).exp())
}

#[inline(always)]
fn gelu(x: f32) -> f32 {
    0.5 * x * (1.0 + erff_approx(x * core::f32::consts::FRAC_1_SQRT_2))
}

fn rms_norm_batch(x: &[f32], t_len: usize, d: usize, w: &[f32], out: &mut [f32]) {
    let inv_d = 1.0 / (d as f32);
    for t in 0..t_len {
        let xr = &x[t * d..(t + 1) * d];
        let or = &mut out[t * d..(t + 1) * d];
        let ms = dot_f32(xr, xr) * inv_d;
        let inv = 1.0 / (ms + 1e-6).sqrt();
        for i in 0..d {
            or[i] = xr[i] * inv * w[i];
        }
    }
}

fn softmax_inplace(v: &mut [f32]) {
    let mut mx = f32::NEG_INFINITY;
    for &x in v.iter() {
        if x > mx {
            mx = x;
        }
    }
    let mut sum = 0.0f32;
    for x in v.iter_mut() {
        let e = (*x - mx).exp();
        *x = e;
        sum += e;
    }
    if sum > 0.0 {
        let inv = 1.0 / sum;
        for x in v.iter_mut() {
            *x *= inv;
        }
    }
}

/// Exact tile relation table matching `pxr_mahjong.model.layers._tile_table`.
fn build_tile_table() -> [[usize; TILES]; TILES] {
    let kind_of = |t: usize| -> (u8, Option<usize>, isize) {
        if t < 27 {
            (0, Some(t / 9), (t % 9) as isize)
        } else if t < 31 {
            (1, None, (t - 27) as isize)
        } else {
            (2, None, (t - 31) as isize)
        }
    };
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut table = [[0usize; TILES]; TILES];
    for i in 0..TILES {
        for j in 0..TILES {
            let (ki, si, ni) = kind_of(i);
            let (kj, sj, nj) = kind_of(j);
            let honor = |k: u8| if k == 1 { "wind" } else { "dragon" };
            let key = if i == j {
                "self".to_string()
            } else if ki == 0 && kj == 0 {
                format!("{} {:+}", if si == sj { "same" } else { "diff" }, ni - nj)
            } else if ki == 0 {
                format!("number->{}", honor(kj))
            } else if kj == 0 {
                format!("{}->number", honor(ki))
            } else {
                format!("{}->{}", honor(ki), honor(kj))
            };
            let next_id = index.len();
            let id = *index.entry(key).or_insert(next_id);
            table[i][j] = id;
        }
    }
    table
}

#[inline(always)]
fn kind_class(k: usize) -> usize {
    if k < 27 {
        k % 9
    } else if k < 31 {
        9
    } else {
        10
    }
}

#[inline(always)]
fn rel_bucket(table: &[[usize; TILES]; TILES], q: i32, k: i32) -> usize {
    if q < 0 || k < 0 {
        EMPTY
    } else {
        table[q as usize][k as usize]
    }
}

fn build_recency_lut() -> [usize; NMAX] {
    let mut lut = [0usize; NMAX];
    for i in 0..NMAX {
        let mut b = 0usize;
        for &e in &ORDER_EDGES {
            if i >= e {
                b += 1;
            }
        }
        lut[i] = b;
    }
    lut
}

fn lgamma_int(n: usize) -> f32 {
    // log(n!)
    let mut s = 0.0f64;
    for k in 2..=n {
        s += (k as f64).ln();
    }
    s as f32
}

/// Precomputed hypergeometric log-probabilities: `[5 unseen_k][137 unseen_total][5 melds][5 copies]`.
fn build_hyper_table() -> Vec<f32> {
    let mut lfac = [0.0f32; 140];
    for i in 0..140 {
        lfac[i] = lgamma_int(i);
    }
    let lc = |a: usize, b: usize| -> f32 { lfac[a] - lfac[b] - lfac[a - b] };
    let mut tab = vec![f32::NEG_INFINITY; 5 * 137 * 5 * 5];
    for k in 0..5usize {
        for n in 0..137usize {
            for melds in 0..5usize {
                let m = 13usize.saturating_sub(3 * melds);
                for c in 0..5usize {
                    let idx = ((k * 137 + n) * 5 + melds) * 5 + c;
                    if c <= k && c <= m && n >= k && (m - c) <= (n - k) && m <= n {
                        tab[idx] = lc(k, c) + lc(n - k, m - c) - lc(n, m);
                    }
                }
            }
        }
    }
    tab
}

// ---- Model weight structures ----

struct LinearW {
    w: Vec<f32>,
    b: Option<Vec<f32>>,
    out_d: usize,
    in_d: usize,
}

// Check the architecture used by the kernels, including embeddings, biases
// and flattened arrays. A checkpoint controls neither side of `expected`.
fn weight<'a>(sd: &'a HashMap<String, Tensor>, key: &str, expected: &[usize]) -> Result<&'a Tensor, String> {
    let t = sd.get(key).ok_or_else(|| format!("Missing tensor {key}"))?;
    if t.shape != expected || t.data.len() != expected.iter().product::<usize>() {
        return Err(format!("Unexpected shape for {key}: expected {expected:?}"));
    }
    Ok(t)
}

impl LinearW {
    fn from_sd(sd: &HashMap<String, Tensor>, prefix: &str, has_bias: bool, dims: [usize; 2]) -> Result<Self, String> {
        let wt = weight(sd, &format!("{prefix}.weight"), &dims)?;
        let b = if has_bias {
            let bt = weight(sd, &format!("{prefix}.bias"), &[dims[0]])?;
            Some(bt.data.clone())
        } else {
            None
        };
        Ok(Self {
            w: wt.data.clone(),
            b,
            out_d: wt.shape[0],
            in_d: wt.shape[1],
        })
    }

    fn apply_batch(&self, x: &[f32], t_len: usize, out: &mut [f32]) {
        linear_batch(x, t_len, self.in_d, &self.w, self.b.as_deref(), self.out_d, out);
    }

    fn apply_vec(&self, x: &[f32], out: &mut [f32]) {
        linear_vec(x, &self.w, self.b.as_deref(), out);
    }

    /// Split columns of a `[out_d, sum(sizes)]` matrix into column blocks.
    fn split_cols(&self, sizes: &[usize]) -> Result<Vec<Vec<f32>>, String> {
        if sizes.iter().sum::<usize>() != self.in_d {
            return Err("Linear column layout mismatch".into());
        }
        let mut out = Vec::with_capacity(sizes.len());
        let mut col0 = 0usize;
        for &sz in sizes {
            let mut blk = vec![0.0f32; self.out_d * sz];
            for r in 0..self.out_d {
                let src = &self.w[r * self.in_d + col0..r * self.in_d + col0 + sz];
                blk[r * sz..(r + 1) * sz].copy_from_slice(src);
            }
            out.push(blk);
            col0 += sz;
        }
        Ok(out)
    }
}

struct EmbW {
    w: Vec<f32>,
    n: usize,
    d: usize,
}

impl EmbW {
    fn from_sd(sd: &HashMap<String, Tensor>, prefix: &str, dims: [usize; 2]) -> Result<Self, String> {
        let t = weight(sd, &format!("{prefix}.weight"), &dims)?;
        Ok(Self {
            w: t.data.clone(),
            n: t.shape[0],
            d: t.shape[1],
        })
    }

    #[inline(always)]
    fn row(&self, idx: usize) -> &[f32] {
        let i = idx.min(self.n - 1);
        &self.w[i * self.d..(i + 1) * self.d]
    }
}

fn get_vec(sd: &HashMap<String, Tensor>, k: &str, dims: &[usize]) -> Result<Vec<f32>, String> {
    Ok(weight(sd, k, dims)?.data.clone())
}

/// Evaluate a `RelationMLP` over all combinations of `sizes` once at load time -> `[combos * heads]`.
fn tabulate_rel_mlp(sd: &HashMap<String, Tensor>, prefix: &str, sizes: &[usize], heads: usize) -> Result<Vec<f32>, String> {
    let total_in: usize = sizes.iter().sum();
    let l0 = LinearW::from_sd(sd, &format!("{prefix}.mlp.0"), true, [64, total_in])?;
    let l2 = LinearW::from_sd(sd, &format!("{prefix}.mlp.2"), true, [heads, 64])?;
    let combos: usize = sizes.iter().product();
    let mut table = vec![0.0f32; combos * heads];
    let mut feat = vec![0.0f32; total_in];
    let mut hid = vec![0.0f32; l0.out_d];
    let mut coords = vec![0usize; sizes.len()];
    for c in 0..combos {
        feat.fill(0.0);
        let mut off = 0usize;
        for (dim, &sz) in sizes.iter().enumerate() {
            feat[off + coords[dim]] = 1.0;
            off += sz;
        }
        l0.apply_vec(&feat, &mut hid);
        for v in &mut hid {
            *v = silu(*v);
        }
        l2.apply_vec(&hid, &mut table[c * heads..(c + 1) * heads]);
        for dim in (0..sizes.len()).rev() {
            coords[dim] += 1;
            if coords[dim] < sizes[dim] {
                break;
            }
            coords[dim] = 0;
        }
    }
    Ok(table)
}

struct FilmW {
    norm: Vec<f32>,
    gamma: LinearW,
    beta: LinearW,
}

impl FilmW {
    fn from_sd(sd: &HashMap<String, Tensor>, prefix: &str) -> Result<Self, String> {
        Ok(Self {
            norm: get_vec(sd, &format!("{prefix}.norm.weight"), &[D_RD])?,
            gamma: LinearW::from_sd(sd, &format!("{prefix}.gamma"), true, [D_RD, D_RD])?,
            beta: LinearW::from_sd(sd, &format!("{prefix}.beta"), true, [D_RD, D_RD])?,
        })
    }

    /// Apply FiLM conditioning to `cells[n, d]` using `seats[4, d]` indexed by `cell_seat[n]`.
    fn apply(&self, cells: &mut [f32], n: usize, seats: &[f32], cell_seat: &[usize]) {
        if n == 0 {
            return;
        }
        let d = self.norm.len();
        let mut sn = vec![0.0f32; 4 * d];
        rms_norm_batch(seats, 4, d, &self.norm, &mut sn);
        let mut g = vec![0.0f32; 4 * d];
        let mut b = vec![0.0f32; 4 * d];
        self.gamma.apply_batch(&sn, 4, &mut g);
        self.beta.apply_batch(&sn, 4, &mut b);
        for i in 0..n {
            let s = cell_seat[i];
            let cr = &mut cells[i * d..(i + 1) * d];
            let gr = &g[s * d..(s + 1) * d];
            let br = &b[s * d..(s + 1) * d];
            for j in 0..d {
                cr[j] = cr[j] * (1.0 + gr[j]) + br[j];
            }
        }
    }
}

struct BlockW {
    d: usize,
    heads: usize,
    dh: usize,
    ffn_h: usize,
    norm_q: Vec<f32>,
    norm_kv: Option<Vec<f32>>,
    q: LinearW,
    k: LinearW,
    v: LinearW,
    out: LinearW,
    norm_ffn: Vec<f32>,
    gate: LinearW,
    up: LinearW,
    down: LinearW,
}

impl BlockW {
    fn from_sd(sd: &HashMap<String, Tensor>, prefix: &str, d: usize, heads: usize, cross: bool) -> Result<Self, String> {
        let ffn_h = if d == D_RD { FFN_RD } else { FFN_POL };
        let gate = LinearW::from_sd(sd, &format!("{prefix}.ffn.gate"), false, [ffn_h, d])?;
        Ok(Self {
            d,
            heads,
            dh: d / heads,
            ffn_h,
            norm_q: get_vec(sd, &format!("{prefix}.norm_q.weight"), &[d])?,
            norm_kv: if cross {
                Some(get_vec(sd, &format!("{prefix}.norm_kv.weight"), &[d])?)
            } else {
                None
            },
            q: LinearW::from_sd(sd, &format!("{prefix}.attn.q"), false, [d, d])?,
            k: LinearW::from_sd(sd, &format!("{prefix}.attn.k"), false, [d, d])?,
            v: LinearW::from_sd(sd, &format!("{prefix}.attn.v"), false, [d, d])?,
            out: LinearW::from_sd(sd, &format!("{prefix}.attn.out"), false, [d, d])?,
            norm_ffn: get_vec(sd, &format!("{prefix}.norm_ffn.weight"), &[d])?,
            gate,
            up: LinearW::from_sd(sd, &format!("{prefix}.ffn.up"), false, [ffn_h, d])?,
            down: LinearW::from_sd(sd, &format!("{prefix}.ffn.down"), false, [d, ffn_h])?,
        })
    }

    /// Run self-attention (`kv == None`) or cross-attention (`kv == Some(...)`) + SwiGLU residual.
    /// `bias` has layout `[heads, nq_out, nk]`.
    /// When `nq_out < nq` (last Policy block optimization), only the first `nq_out` query outputs are computed.
    fn forward(
        &self,
        x: &[f32],
        nq: usize,
        kv: Option<(&[f32], usize)>,
        bias: &[f32],
        nq_out: usize,
    ) -> Vec<f32> {
        let d = self.d;
        let h_cnt = self.heads;
        let dh = self.dh;
        let scale = 1.0 / (dh as f32).sqrt();

        let (h_q_all, h_kv, nk) = if let Some((kv_buf, nk_len)) = kv {
            let mut hq = vec![0.0f32; nq_out * d];
            rms_norm_batch(&x[..nq_out * d], nq_out, d, &self.norm_q, &mut hq);
            let mut hkv = vec![0.0f32; nk_len * d];
            let nkv_w = self.norm_kv.as_deref().unwrap_or(&self.norm_q);
            rms_norm_batch(kv_buf, nk_len, d, nkv_w, &mut hkv);
            (hq, hkv, nk_len)
        } else {
            let mut h_all = vec![0.0f32; nq * d];
            rms_norm_batch(x, nq, d, &self.norm_q, &mut h_all);
            let hq = h_all[..nq_out * d].to_vec();
            (hq, h_all, nq)
        };

        let mut q_proj = vec![0.0f32; nq_out * d];
        let mut k_proj = vec![0.0f32; nk * d];
        let mut v_proj = vec![0.0f32; nk * d];
        self.q.apply_batch(&h_q_all, nq_out, &mut q_proj);
        self.k.apply_batch(&h_kv, nk, &mut k_proj);
        self.v.apply_batch(&h_kv, nk, &mut v_proj);

        // Attention: [h, i, j]
        let mut attn_cat = vec![0.0f32; nq_out * d];
        let mut scores = vec![0.0f32; nk];
        for h in 0..h_cnt {
            let h_off = h * dh;
            let b_head = &bias[h * nq_out * nk..(h + 1) * nq_out * nk];
            for i in 0..nq_out {
                let qi = &q_proj[i * d + h_off..i * d + h_off + dh];
                let bi = &b_head[i * nk..(i + 1) * nk];
                for j in 0..nk {
                    let kj = &k_proj[j * d + h_off..j * d + h_off + dh];
                    scores[j] = dot_f32(qi, kj) * scale + bi[j];
                }
                softmax_inplace(&mut scores);
                let out_slice = &mut attn_cat[i * d + h_off..i * d + h_off + dh];
                for j in 0..nk {
                    let w = scores[j];
                    if w > 0.0 {
                        let vj = &v_proj[j * d + h_off..j * d + h_off + dh];
                        axpy_f32(out_slice, vj, w);
                    }
                }
            }
        }

        let mut res = x[..nq_out * d].to_vec();
        let mut attn_out = vec![0.0f32; nq_out * d];
        self.out.apply_batch(&attn_cat, nq_out, &mut attn_out);
        add_slice(&mut res, &attn_out);

        // Pre-norm SwiGLU FFN
        let mut hn = vec![0.0f32; nq_out * d];
        rms_norm_batch(&res, nq_out, d, &self.norm_ffn, &mut hn);
        let mut g_buf = vec![0.0f32; nq_out * self.ffn_h];
        let mut u_buf = vec![0.0f32; nq_out * self.ffn_h];
        self.gate.apply_batch(&hn, nq_out, &mut g_buf);
        self.up.apply_batch(&hn, nq_out, &mut u_buf);
        for i in 0..g_buf.len() {
            g_buf[i] = silu(g_buf[i]) * u_buf[i];
        }
        let mut ffn_out = vec![0.0f32; nq_out * d];
        self.down.apply_batch(&g_buf, nq_out, &mut ffn_out);
        add_slice(&mut res, &ffn_out);
        res
    }
}

struct ReadLayerW {
    film: FilmW,
    cell_read: Option<BlockW>,
    cell_read_bias: Option<Vec<f32>>, // [172, 4]
    token_read: BlockW,
    token_read_bias: Vec<f32>, // [4472, 4]
    seat_mix: BlockW,
    seat_mix_bias: Vec<f32>, // precomputed [4, 35, 35]
}

pub struct PxrWeights {
    pub tile_table: [[usize; TILES]; TILES],
    pub recency_lut: [usize; NMAX],
    pub hyper_table: Vec<f32>,
    pub tau: f32,

    // Reader event loop weights
    k_null: Vec<f32>, // [4, 32]
    v_null: Vec<f32>, // [4, 32]
    null: Vec<f32>,   // [128]
    e_type: EmbW,
    e_class: EmbW,
    e_cons: EmbW,
    e_crel: EmbW,
    e_flags: LinearW,
    e_turn: EmbW,
    c_wind: EmbW,
    c_round: EmbW,
    c_honba: EmbW,
    c_kyotaku: EmbW,
    c_scores: LinearW,
    p0_lin: LinearW,
    rel4: EmbW,
    rstat: EmbW,
    wq_e: Vec<f32>,
    wq_p: Vec<f32>,
    wq_a: Vec<f32>,
    wkv_parts: Vec<f32>,
    wkv_f: Vec<f32>,
    wkv_a: Vec<f32>,
    bias_a: Vec<f32>, // [2236, 4]
    bias_b: Vec<f32>, // [96, 4]
    a_o: LinearW,
    wx_e: Vec<f32>,
    wx_pa: Vec<f32>,
    wx_a: Vec<f32>,
    wx_r: Vec<f32>,
    wx_rd: Vec<f32>,
    px_b: Vec<f32>,
    gru_wih: Vec<f32>, // [384, 128]
    gru_whh: Vec<f32>, // [384, 128]
    gru_bih: Vec<f32>, // [384]
    gru_bhh: Vec<f32>, // [384]
    wn_e: Vec<f32>,
    wn_p: Vec<f32>,
    wn_rd: Vec<f32>,
    wn_a: Vec<f32>,
    n0_b: Vec<f32>,
    n2: LinearW,
    f_class: EmbW,
    f_flags: LinearW,
    f_pos: EmbW,
    f_glob: EmbW,

    // Reader readout weights
    cell_in: LinearW,
    cell_taken: EmbW,
    cell_seat: EmbW,
    cell_ago: EmbW,
    kind_disc: EmbW,
    kind_meld: EmbW,
    kind_wind: EmbW,
    kind_public: EmbW,
    kind_own: EmbW,
    kind_dora: EmbW,
    kind_round: EmbW,
    kind_class: EmbW,
    kind_seat: EmbW,
    kind_drawn: EmbW,
    seat_p: LinearW,
    seat_riichi: EmbW,
    seat_melds: EmbW,
    seat_wind: EmbW,
    seat_obs: EmbW,
    seat_id: EmbW,
    meld_type: EmbW,
    meld_from: EmbW,
    seat_score: LinearW,
    seat_rank: EmbW,
    round_kyoku: EmbW,
    round_honba: EmbW,
    round_kyotaku: EmbW,
    round_live: EmbW,
    seat_dkind: EmbW,
    film0: FilmW,
    rd_layers: Vec<ReadLayerW>,
    rd_norm: Vec<f32>,
    rd_seat_norm: Vec<f32>,
    rd_cnt: LinearW,
    rd_wait: LinearW,
    rd_ten0: LinearW,
    rd_ten2: LinearW,

    // Policy weights
    own_in: LinearW,
    glob_in: LinearW,
    kind_emb: EmbW,
    hand_blocks: Vec<BlockW>,
    hand_rel_bias: Vec<Vec<f32>>, // precomputed [8, 35, 35]
    hand_data: Vec<LinearW>,      // [8, 4]
    ro_kind: LinearW,
    ro_seat: LinearW,
    seat5: LinearW,
    blocks: Vec<BlockW>,
    blocks_bias: Vec<Vec<f32>>, // precomputed [8, 175, 175] (or [8, 35, 175] for last block)
    pol_norm: Vec<f32>,
    kan_head: LinearW,
    glob_head: LinearW,
    tr_in: LinearW,
    tr_call: EmbW,
    tr_ffn_norm: Vec<f32>,
    tr_ffn1: LinearW,
    tr_ffn3: LinearW,
    tr_norm: Vec<f32>,
    b_head: LinearW,
    r_head: LinearW,
    call_mlp0: LinearW,
    call_mlp2: LinearW,
}

impl PxrWeights {
    pub fn from_state_dict(sd: &HashMap<String, Tensor>) -> Result<Self, String> {
        let tile_table = build_tile_table();
        let recency_lut = build_recency_lut();
        let hyper_table = build_hyper_table();

        let a_q = LinearW::from_sd(sd, "rd.a_q", false, [128, 288])?;
        let wq = a_q.split_cols(&[D_RD, DP_RD, 32])?;
        let a_kv = LinearW::from_sd(sd, "rd.a_kv", false, [256, 288])?;
        let wkv = a_kv.split_cols(&[4 * DL_RD, D_RD, 32])?;
        let px = LinearW::from_sd(sd, "rd.px", true, [128, 448])?;
        let wx = px.split_cols(&[D_RD, DP_RD, 32, 32, D_RD])?;
        let n0 = LinearW::from_sd(sd, "rd.n_out.0", true, [128, 416])?;
        let wn = n0.split_cols(&[D_RD, DP_RD, D_RD, 32])?;

        let bias_a = tabulate_rel_mlp(sd, "rd.bias_a", &[RECENCY_BUCKETS, SEATS, REL_BUCKETS], H_RD)?;
        let bias_b = tabulate_rel_mlp(sd, "rd.bias_b", &[SEATS, SEATS, 3, 2], H_RD)?;

        // ReadLayers (2 layers)
        let mut mix_idx = [[0usize; TILES + 1]; TILES + 1];
        for i in 0..=TILES {
            for j in 0..=TILES {
                let qi = if i < TILES { i as i32 } else { -1 };
                let kj = if j < TILES { j as i32 } else { -1 };
                mix_idx[i][j] = rel_bucket(&tile_table, qi, kj);
            }
        }
        let mut rd_layers = Vec::with_capacity(2);
        for l in 0..2 {
            let p = format!("rd.layers.{l}");
            let has_cr = sd.contains_key(&format!("{p}.cell_read.norm_q.weight"));
            let cell_read = if has_cr {
                Some(BlockW::from_sd(sd, &format!("{p}.cell_read"), D_RD, H_RD, true)?)
            } else {
                None
            };
            let cell_read_bias = if has_cr {
                Some(tabulate_rel_mlp(sd, &format!("{p}.cell_read_bias"), &[REL_BUCKETS, SEATS], H_RD)?)
            } else {
                None
            };
            let token_read = BlockW::from_sd(sd, &format!("{p}.token_read"), D_RD, H_RD, true)?;
            let token_read_bias = tabulate_rel_mlp(
                sd,
                &format!("{p}.token_read_bias"),
                &[2, REL_BUCKETS, SEATS, RECENCY_BUCKETS],
                H_RD,
            )?;
            let seat_mix = BlockW::from_sd(sd, &format!("{p}.seat_mix"), D_RD, H_RD, false)?;
            let mix_tab = tabulate_rel_mlp(sd, &format!("{p}.seat_mix_bias"), &[REL_BUCKETS], H_RD)?;
            let mut seat_mix_bias = vec![0.0f32; H_RD * (TILES + 1) * (TILES + 1)];
            for h in 0..H_RD {
                for i in 0..=TILES {
                    for j in 0..=TILES {
                        let b = mix_idx[i][j];
                        seat_mix_bias[(h * (TILES + 1) + i) * (TILES + 1) + j] = mix_tab[b * H_RD + h];
                    }
                }
            }
            rd_layers.push(ReadLayerW {
                film: FilmW::from_sd(sd, &format!("{p}.film"))?,
                cell_read,
                cell_read_bias,
                token_read,
                token_read_bias,
                seat_mix,
                seat_mix_bias,
            });
        }

        // Policy hand blocks (2)
        let mut hand_blocks = Vec::with_capacity(2);
        let mut hand_rel_bias = Vec::with_capacity(2);
        let mut hand_data = Vec::with_capacity(2);
        for l in 0..2 {
            hand_blocks.push(BlockW::from_sd(sd, &format!("hand_blocks.{l}"), D_POL, H_POL, false)?);
            let hr = EmbW::from_sd(sd, &format!("hand_rel.{l}"), [REL_BUCKETS, H_POL])?;
            let mut b35 = vec![0.0f32; H_POL * 35 * 35];
            for h in 0..H_POL {
                for i in 0..35 {
                    for j in 0..35 {
                        let bucket = if i < TILES && j < TILES {
                            tile_table[i][j]
                        } else {
                            EMPTY
                        };
                        b35[(h * 35 + i) * 35 + j] = hr.row(bucket)[h];
                    }
                }
            }
            hand_rel_bias.push(b35);
            hand_data.push(LinearW::from_sd(sd, &format!("hand_data.{l}"), false, [H_POL, 4])?);
        }

        // Policy 175-token relation tables
        let mut tok_kind = [-1i32; N_TOK];
        let mut tok_seat = [0usize; N_TOK];
        let mut tok_typ = [0usize; N_TOK];
        for i in 0..TILES {
            tok_kind[i] = i as i32;
            tok_seat[i] = 0;
            tok_typ[i] = 0;
        }
        tok_kind[TILES] = -1;
        tok_seat[TILES] = 0;
        tok_typ[TILES] = 1;
        for s in 0..SEATS {
            for k in 0..TILES {
                let idx = TILES + 1 + s * TILES + k;
                tok_kind[idx] = k as i32;
                tok_seat[idx] = s;
                tok_typ[idx] = 2;
            }
        }
        for s in 0..SEATS {
            let idx = TILES + 1 + SEATS * TILES + s;
            tok_kind[idx] = -1;
            tok_seat[idx] = s;
            tok_typ[idx] = 3;
        }

        let mut blocks = Vec::with_capacity(4);
        let mut blocks_bias = Vec::with_capacity(4);
        for r in 0..4 {
            blocks.push(BlockW::from_sd(sd, &format!("blocks.{r}"), D_POL, H_POL, false)?);
            let tr = EmbW::from_sd(sd, &format!("t_rel.{r}"), [REL_BUCKETS, H_POL])?;
            let ts = EmbW::from_sd(sd, &format!("t_seat.{r}"), [SEATS, H_POL])?;
            let tp = EmbW::from_sd(sd, &format!("t_pair.{r}"), [16, H_POL])?;
            let nq = if r == 3 { TILES + 1 } else { N_TOK };
            let mut b175 = vec![0.0f32; H_POL * nq * N_TOK];
            for h in 0..H_POL {
                for i in 0..nq {
                    for j in 0..N_TOK {
                        let rb = rel_bucket(&tile_table, tok_kind[i], tok_kind[j]);
                        let sb = (tok_seat[i] + SEATS - tok_seat[j]) % SEATS;
                        let pb = tok_typ[i] * 4 + tok_typ[j];
                        b175[(h * nq + i) * N_TOK + j] = tr.row(rb)[h] + ts.row(sb)[h] + tp.row(pb)[h];
                    }
                }
            }
            blocks_bias.push(b175);
        }

        Ok(Self {
            tile_table,
            recency_lut,
            hyper_table,
            tau: 0.01,
            k_null: get_vec(sd, "rd.k_null", &[4, 32])?,
            v_null: get_vec(sd, "rd.v_null", &[4, 32])?,
            null: get_vec(sd, "rd.null", &[1, 1, 128])?,
            e_type: EmbW::from_sd(sd, "rd.e_type", [10, 128])?,
            e_class: EmbW::from_sd(sd, "rd.e_class", [12, 128])?,
            e_cons: EmbW::from_sd(sd, "rd.e_cons", [12, 128])?,
            e_crel: EmbW::from_sd(sd, "rd.e_crel", [43, 128])?,
            e_flags: LinearW::from_sd(sd, "rd.e_flags", false, [128, 7])?,
            e_turn: EmbW::from_sd(sd, "rd.e_turn", [32, 128])?,
            c_wind: EmbW::from_sd(sd, "rd.c_wind", [4, 128])?,
            c_round: EmbW::from_sd(sd, "rd.c_round", [9, 128])?,
            c_honba: EmbW::from_sd(sd, "rd.c_honba", [8, 128])?,
            c_kyotaku: EmbW::from_sd(sd, "rd.c_kyotaku", [6, 128])?,
            c_scores: LinearW::from_sd(sd, "rd.c_scores", true, [128, 4])?,
            p0_lin: LinearW::from_sd(sd, "rd.p0.1", true, [128, 128])?,
            rel4: EmbW::from_sd(sd, "rd.rel4", [4, 32])?,
            rstat: EmbW::from_sd(sd, "rd.rstat", [2, 32])?,
            wq_e: wq[0].clone(),
            wq_p: wq[1].clone(),
            wq_a: wq[2].clone(),
            wkv_parts: wkv[0].clone(),
            wkv_f: wkv[1].clone(),
            wkv_a: wkv[2].clone(),
            bias_a,
            bias_b,
            a_o: LinearW::from_sd(sd, "rd.a_o", false, [128, 128])?,
            wx_e: wx[0].clone(),
            wx_pa: wx[1].clone(),
            wx_a: wx[2].clone(),
            wx_r: wx[3].clone(),
            wx_rd: wx[4].clone(),
            px_b: px.b.unwrap(),
            gru_wih: get_vec(sd, "rd.gru.weight_ih", &[384, 128])?,
            gru_whh: get_vec(sd, "rd.gru.weight_hh", &[384, 128])?,
            gru_bih: get_vec(sd, "rd.gru.bias_ih", &[384])?,
            gru_bhh: get_vec(sd, "rd.gru.bias_hh", &[384])?,
            wn_e: wn[0].clone(),
            wn_p: wn[1].clone(),
            wn_rd: wn[2].clone(),
            wn_a: wn[3].clone(),
            n0_b: n0.b.unwrap(),
            n2: LinearW::from_sd(sd, "rd.n_out.2", true, [32, 128])?,
            f_class: EmbW::from_sd(sd, "rd.f_class", [11, 128])?,
            f_flags: LinearW::from_sd(sd, "rd.f_flags", false, [128, 9])?,
            f_pos: EmbW::from_sd(sd, "rd.f_pos", [32, 128])?,
            f_glob: EmbW::from_sd(sd, "rd.f_glob", [96, 128])?,
            cell_in: LinearW::from_sd(sd, "rd.cell_in", false, [128, 128])?,
            cell_taken: EmbW::from_sd(sd, "rd.cell_taken", [5, 128])?,
            cell_seat: EmbW::from_sd(sd, "rd.cell_seat", [4, 128])?,
            cell_ago: EmbW::from_sd(sd, "rd.cell_ago", [96, 128])?,
            kind_disc: EmbW::from_sd(sd, "rd.kind_disc", [5, 128])?,
            kind_meld: EmbW::from_sd(sd, "rd.kind_meld", [5, 128])?,
            kind_wind: EmbW::from_sd(sd, "rd.kind_wind", [2, 128])?,
            kind_public: EmbW::from_sd(sd, "rd.kind_public", [5, 128])?,
            kind_own: EmbW::from_sd(sd, "rd.kind_own", [5, 128])?,
            kind_dora: EmbW::from_sd(sd, "rd.kind_dora", [2, 128])?,
            kind_round: EmbW::from_sd(sd, "rd.kind_round", [2, 128])?,
            kind_class: EmbW::from_sd(sd, "rd.kind_class", [11, 128])?,
            kind_seat: EmbW::from_sd(sd, "rd.kind_seat", [4, 128])?,
            kind_drawn: EmbW::from_sd(sd, "rd.kind_drawn", [2, 128])?,
            seat_p: LinearW::from_sd(sd, "rd.seat_p", false, [128, 128])?,
            seat_riichi: EmbW::from_sd(sd, "rd.seat_riichi", [2, 128])?,
            seat_melds: EmbW::from_sd(sd, "rd.seat_melds", [5, 128])?,
            seat_wind: EmbW::from_sd(sd, "rd.seat_wind", [4, 128])?,
            seat_obs: EmbW::from_sd(sd, "rd.seat_obs", [2, 128])?,
            seat_id: EmbW::from_sd(sd, "rd.seat_id", [4, 128])?,
            meld_type: EmbW::from_sd(sd, "rd.meld_type", [6, 128])?,
            meld_from: EmbW::from_sd(sd, "rd.meld_from", [5, 128])?,
            seat_score: LinearW::from_sd(sd, "rd.seat_score", false, [128, 1])?,
            seat_rank: EmbW::from_sd(sd, "rd.seat_rank", [4, 128])?,
            round_kyoku: EmbW::from_sd(sd, "rd.round_kyoku", [9, 128])?,
            round_honba: EmbW::from_sd(sd, "rd.round_honba", [6, 128])?,
            round_kyotaku: EmbW::from_sd(sd, "rd.round_kyotaku", [6, 128])?,
            round_live: EmbW::from_sd(sd, "rd.round_live", [5, 128])?,
            seat_dkind: EmbW::from_sd(sd, "rd.seat_dkind", [4, 128])?,
            film0: FilmW::from_sd(sd, "rd.film0")?,
            rd_layers,
            rd_norm: get_vec(sd, "rd.norm.weight", &[128])?,
            rd_seat_norm: get_vec(sd, "rd.seat_norm.weight", &[128])?,
            rd_cnt: LinearW::from_sd(sd, "rd.cnt", true, [5, 128])?,
            rd_wait: LinearW::from_sd(sd, "rd.wait", true, [1, 128])?,
            rd_ten0: LinearW::from_sd(sd, "rd.ten.0", true, [128, 128])?,
            rd_ten2: LinearW::from_sd(sd, "rd.ten.2", true, [1, 128])?,
            own_in: LinearW::from_sd(sd, "own_in", true, [256, 173])?,
            glob_in: LinearW::from_sd(sd, "glob_in", true, [256, 162])?,
            kind_emb: EmbW::from_sd(sd, "kind_emb", [11, 256])?,
            hand_blocks,
            hand_rel_bias,
            hand_data,
            ro_kind: LinearW::from_sd(sd, "ro_kind", true, [256, 128])?,
            ro_seat: LinearW::from_sd(sd, "ro_seat", true, [256, 128])?,
            seat5: LinearW::from_sd(sd, "seat5", false, [256, 5])?,
            blocks,
            blocks_bias,
            pol_norm: get_vec(sd, "norm.weight", &[256])?,
            kan_head: LinearW::from_sd(sd, "kan_head", true, [1, 256])?,
            glob_head: LinearW::from_sd(sd, "glob_head", true, [5, 256])?,
            tr_in: LinearW::from_sd(sd, "tr_in", true, [256, 77])?,
            tr_call: EmbW::from_sd(sd, "tr_call", [5, 256])?,
            tr_ffn_norm: get_vec(sd, "tr_ffn.0.weight", &[256])?,
            tr_ffn1: LinearW::from_sd(sd, "tr_ffn.1", true, [512, 256])?,
            tr_ffn3: LinearW::from_sd(sd, "tr_ffn.3", true, [256, 512])?,
            tr_norm: get_vec(sd, "tr_norm.weight", &[256])?,
            b_head: LinearW::from_sd(sd, "b_head", true, [1, 256])?,
            r_head: LinearW::from_sd(sd, "r_head", true, [1, 256])?,
            call_mlp0: LinearW::from_sd(sd, "call_mlp.0", true, [256, 512])?,
            call_mlp2: LinearW::from_sd(sd, "call_mlp.2", true, [1, 256])?,
        })
    }

    fn cell_facts(&self, ci: &[u8; 10], kind: i8, dora_now: u8, bakaze: i32, oya: i32) -> [f32; D_RD] {
        let k0 = kind.max(0) as usize;
        let flags = [
            f32::from(ci[1]),
            f32::from(ci[2]),
            f32::from(ci[3]),
            f32::from(ci[4]),
            f32::from(ci[5]),
            f32::from(ci[6]),
            f32::from(dora_now),
            f32::from(u8::from(k0 as i32 == 27 + bakaze)),
            f32::from(u8::from(k0 as i32 == 27 + (i32::from(ci[0]) - oya).rem_euclid(4))),
        ];
        let mut out = [0.0f32; D_RD];
        self.f_flags.apply_vec(&flags, &mut out);
        add_slice(&mut out, self.f_class.row(kind_class(k0)));
        add_slice(&mut out, self.f_pos.row(usize::from(ci[7]).min(31)));
        add_slice(&mut out, self.f_glob.row(usize::from(ci[8]).min(NMAX - 1)));
        out
    }
}

fn round_class(ctx: &[i32; 10]) -> usize {
    if ctx[0] >= 2 {
        8
    } else {
        (4 * ctx[0] + ctx[1] - 1).clamp(0, 8) as usize
    }
}

/// Carried per-kyoku Reader recurrent state (`P`, `K`, `V`, `R`).
pub struct ReaderState {
    pub p: [[f32; DP_RD]; SEATS],
    /// `[SEATS][H_RD][NMAX + 1][DH_RD]`, slot 0 = null cell, slot i+1 = cell i
    pub k: Vec<f32>,
    pub v: Vec<f32>,
    /// `[NMAX][SEATS][DL_RD]`
    pub r: Vec<f32>,
}

impl ReaderState {
    pub fn start(w: &PxrWeights, ctx: &[i32; 10]) -> Self {
        let mut p = [[0.0f32; DP_RD]; SEATS];
        let rc = round_class(ctx);
        let honba = ctx[2].clamp(0, 7) as usize;
        let kyotaku = ctx[3].clamp(0, 5) as usize;
        let oya = ctx[4].rem_euclid(4) as usize;
        let sc: [f32; 4] = core::array::from_fn(|j| ctx[5 + j] as f32 / 10000.0);

        for j in 0..SEATS {
            let wind = (j + SEATS - oya) % SEATS;
            let rel_sc = [
                sc[j],
                sc[(j + 1) % 4] - sc[j],
                sc[(j + 2) % 4] - sc[j],
                sc[(j + 3) % 4] - sc[j],
            ];
            let mut acc = [0.0f32; DP_RD];
            w.c_scores.apply_vec(&rel_sc, &mut acc);
            add_slice(&mut acc, w.c_wind.row(wind));
            add_slice(&mut acc, w.c_round.row(rc));
            add_slice(&mut acc, w.c_honba.row(honba));
            add_slice(&mut acc, w.c_kyotaku.row(kyotaku));
            for x in &mut acc {
                *x = gelu(*x);
            }
            w.p0_lin.apply_vec(&acc, &mut p[j]);
        }

        let kv_stride = NMAX + 1;
        let mut k = vec![0.0f32; SEATS * H_RD * kv_stride * DH_RD];
        let mut v = vec![0.0f32; SEATS * H_RD * kv_stride * DH_RD];
        for s in 0..SEATS {
            for h in 0..H_RD {
                let dst = ((s * H_RD + h) * kv_stride) * DH_RD;
                let src = h * DH_RD;
                k[dst..dst + DH_RD].copy_from_slice(&w.k_null[src..src + DH_RD]);
                v[dst..dst + DH_RD].copy_from_slice(&w.v_null[src..src + DH_RD]);
            }
        }
        let r = vec![0.0f32; NMAX * SEATS * DL_RD];
        Self { p, k, v, r }
    }

    /// Advance Reader state by one public event `step` at event index `tstep`.
    /// `ci_seat`, `kc`, `take_step` reflect the river cells `0..step.n_b` BEFORE this event.
    pub fn step_event(
        &mut self,
        w: &PxrWeights,
        ctx: &[i32; 10],
        step: &Step,
        tstep: i16,
        ci_before: &[[u8; 10]; NMAX],
        kc_before: &[i8; NMAX],
        take_step_before: &[i16; NMAX],
    ) {
        let ev = step.row;
        let typ = ev[0];
        if typ <= 0 {
            return;
        }
        let a = ev[1].max(0) as usize;
        let k = ev[2];
        let bakaze = ctx[0];
        let oya = ctx[4];
        let n_b = step.n_b as usize;

        // 1. Event embedding `e [D_RD]`
        let eflags = [
            f32::from(ev[3]),
            f32::from(ev[4]),
            f32::from(step.decl_a * u8::from(typ == 1)),
            f32::from(step.riichi_a),
            f32::from(step.dora_k),
            f32::from(u8::from(i32::from(k) == 27 + bakaze)),
            f32::from(u8::from(i32::from(k) == 27 + (a as i32 - oya).rem_euclid(4))),
        ];
        let mut e = [0.0f32; D_RD];
        w.e_flags.apply_vec(&eflags, &mut e);
        add_slice(&mut e, w.e_type.row(typ as usize));
        let kcls_idx = if k >= 0 { kind_class(k as usize) + 1 } else { 0 };
        add_slice(&mut e, w.e_class.row(kcls_idx));
        for &c in &ev[6..9] {
            if c >= 0 {
                add_slice(&mut e, w.e_cons.row(kind_class(c as usize) + 1));
                let rb = rel_bucket(&w.tile_table, i32::from(k), i32::from(c));
                add_slice(&mut e, w.e_crel.row(rb));
            } else {
                add_slice(&mut e, w.e_cons.row(0));
            }
        }
        add_slice(&mut e, w.e_turn.row(usize::from(step.nd_a).min(31)));

        // Common projections of `e`
        let mut qe_e = [0.0f32; D_RD];
        linear_vec(&e, &w.wq_e, None, &mut qe_e);
        let mut pxe_e = w.px_b.clone();
        add_linear_vec(&e, &w.wx_e, &mut pxe_e);
        add_linear_vec(&self.p[a], &w.wx_pa, &mut pxe_e);
        let mut ne_e = w.n0_b.clone();
        add_linear_vec(&e, &w.wn_e, &mut ne_e);

        // 2. Per-seat river read + GRU update
        let scale = 1.0 / (DH_RD as f32).sqrt();
        let kv_stride = NMAX + 1;
        let mut rd_out = [[0.0f32; D_RD]; SEATS];
        let mut p_new = [[0.0f32; DP_RD]; SEATS];
        let mut scores = [0.0f32; NMAX + 1];

        for s in 0..SEATS {
            let rel_as = (a + SEATS - s) % SEATS;
            let ap = w.rel4.row(rel_as);
            let rs = w.rstat.row(usize::from(step.riichi_b[s]));

            // q [D_RD] -> [H_RD, DH_RD]
            let mut q = qe_e;
            add_linear_vec(&self.p[s], &w.wq_p, &mut q);
            add_linear_vec(ap, &w.wq_a, &mut q);

            let mut attn_cat = [0.0f32; D_RD];
            let rat_s = step.rat_b[s];
            for h in 0..H_RD {
                let qh = &q[h * DH_RD..(h + 1) * DH_RD];
                let base_kv = ((s * H_RD + h) * kv_stride) * DH_RD;
                // Null cell at pos 0
                scores[0] = dot_f32(qh, &self.k[base_kv..base_kv + DH_RD]) * scale;
                // Existing river cells 0..n_b at slots 1..=n_b
                for pos in 0..n_b {
                    let cseat = usize::from(ci_before[pos][0]);
                    let kc = kc_before[pos];
                    let since = (n_b - 1 - pos).min(NMAX - 1);
                    let rec = w.recency_lut[since];
                    let rel_cs = (cseat + SEATS - s) % SEATS;
                    let rel_kk = rel_bucket(&w.tile_table, i32::from(k), i32::from(kc));
                    let ia = (rec * SEATS + rel_cs) * REL_BUCKETS + rel_kk;

                    let rel_ca = (cseat + SEATS - a) % SEATS;
                    let phase = if rat_s < 0 {
                        0
                    } else if (pos as i8) < rat_s {
                        1
                    } else {
                        2
                    };
                    let called = usize::from(
                        (take_step_before[pos] >= 0 && take_step_before[pos] < tstep)
                            || ((2..=4).contains(&typ) && pos + 1 == n_b),
                    );
                    let ib = ((rel_as * SEATS + rel_ca) * 3 + phase) * 2 + called;
                    let bias = w.bias_a[ia * H_RD + h] + w.bias_b[ib * H_RD + h];
                    let k_off = base_kv + (pos + 1) * DH_RD;
                    scores[pos + 1] = dot_f32(qh, &self.k[k_off..k_off + DH_RD]) * scale + bias;
                }
                softmax_inplace(&mut scores[..n_b + 1]);
                let out_h = &mut attn_cat[h * DH_RD..(h + 1) * DH_RD];
                for pos in 0..=n_b {
                    let wt = scores[pos];
                    if wt > 0.0 {
                        let v_off = base_kv + pos * DH_RD;
                        axpy_f32(out_h, &self.v[v_off..v_off + DH_RD], wt);
                    }
                }
            }
            w.a_o.apply_vec(&attn_cat, &mut rd_out[s]);

            // GRU input `inp [DP_RD]`
            let mut inp = [0.0f32; DP_RD];
            inp.copy_from_slice(&pxe_e);
            add_linear_vec(ap, &w.wx_a, &mut inp);
            add_linear_vec(rs, &w.wx_r, &mut inp);
            add_linear_vec(&rd_out[s], &w.wx_rd, &mut inp);

            // GRUCell
            let mut gi = [0.0f32; 3 * DP_RD];
            let mut gh = [0.0f32; 3 * DP_RD];
            linear_vec(&inp, &w.gru_wih, Some(&w.gru_bih), &mut gi);
            linear_vec(&self.p[s], &w.gru_whh, Some(&w.gru_bhh), &mut gh);
            for i in 0..DP_RD {
                let r_gate = sigmoid(gi[i] + gh[i]);
                let z_gate = sigmoid(gi[DP_RD + i] + gh[DP_RD + i]);
                let n_gate = (gi[2 * DP_RD + i] + r_gate * gh[2 * DP_RD + i]).tanh();
                p_new[s][i] = (1.0 - z_gate) * n_gate + z_gate * self.p[s][i];
            }
        }
        self.p = p_new;

        // 3. New cell (only needed when writing a discard cell!)
        if step.write && n_b < NMAX {
            let mut new_parts = [[0.0f32; DL_RD]; SEATS];
            for s in 0..SEATS {
                let rel_as = (a + SEATS - s) % SEATS;
                let ap = w.rel4.row(rel_as);
                let mut h = [0.0f32; D_RD];
                h.copy_from_slice(&ne_e);
                add_linear_vec(&self.p[s], &w.wn_p, &mut h);
                add_linear_vec(&rd_out[s], &w.wn_rd, &mut h);
                add_linear_vec(ap, &w.wn_a, &mut h);
                for x in &mut h {
                    *x = gelu(*x);
                }
                w.n2.apply_vec(&h, &mut new_parts[s]);
            }
            // Store R[n_b]
            for s in 0..SEATS {
                let off = (n_b * SEATS + s) * DL_RD;
                self.r[off..off + DL_RD].copy_from_slice(&new_parts[s]);
            }
            // Compute K, V for the new cell
            let ci_new = [
                a as u8,
                ev[3] as u8,
                ev[4] as u8,
                step.decl_a,
                step.riichi_a,
                step.called_a,
                step.after_a,
                step.nd_a,
                step.n_b,
                0,
            ];
            let facts = w.cell_facts(&ci_new, k, step.dora_k, bakaze, oya);
            let mut kv_f = [0.0f32; 2 * D_RD];
            linear_vec(&facts, &w.wkv_f, None, &mut kv_f);
            for s in 0..SEATS {
                let rel_as = (a + SEATS - s) % SEATS;
                let ap = w.rel4.row(rel_as);
                let mut parts = [0.0f32; 4 * DL_RD];
                for m in 0..SEATS {
                    parts[m * DL_RD..(m + 1) * DL_RD].copy_from_slice(&new_parts[(s + m) % SEATS]);
                }
                let mut kv = kv_f;
                add_linear_vec(ap, &w.wkv_a, &mut kv);
                add_linear_vec(&parts, &w.wkv_parts, &mut kv);
                for h in 0..H_RD {
                    let dst = ((s * H_RD + h) * kv_stride + (n_b + 1)) * DH_RD;
                    self.k[dst..dst + DH_RD].copy_from_slice(&kv[h * DH_RD..(h + 1) * DH_RD]);
                    self.v[dst..dst + DH_RD].copy_from_slice(&kv[D_RD + h * DH_RD..D_RD + (h + 1) * DH_RD]);
                }
            }
        }
    }
}

/// All decision inputs needed by `PxrWeights::eval_decision`.
pub struct DecisionInput<'a> {
    pub ctx: &'a [i32; 10],
    pub n_cells: usize,
    pub ci: &'a [[u8; 10]; NMAX],
    pub kc: &'a [i8; NMAX],
    pub taker: &'a [i8; NMAX],
    pub take_step: &'a [i16; NMAX],
    pub riichi: &'a [u8; 4],
    pub meld_k: &'a [[u8; 34]; 4],
    pub meld_t: &'a [[u8; 6]; 4],
    pub meld_f: &'a [[u8; 5]; 4],
    pub dora: &'a [u8; 34],
    pub observer: usize,
    pub own: &'a [u8; 34],
    pub vis: &'a [u8; 34],
    pub live: u8,
    pub drawn: i8,
    pub dkind: u8,
    pub melds_opp: [u8; 3],
    pub legal: &'a [u8; N_ACTIONS],
    pub rows: &'a [f32],       // [37 * 21]
    pub dp_rows: &'a [f32],    // [37 * 56]
    pub dp_hand: &'a [f32],    // [4]
    pub own_static: &'a [f32], // [34 * 19]
    pub glob_pre: &'a [f32],   // [35]
    pub seat5: &'a [f32],      // [3 * 5]
    pub react: &'a [f32],      // [10 * 5]
    pub react_hv: &'a [f32],   // [10 * 6]
    pub react_eff: &'a [u8],   // [10 * 34]
    pub eff_after: &'a [u8],   // [37 * 34]
    pub hand_rel: &'a [i8],    // [34 * 34 * 4]
    pub t_rows: &'a [f32],     // [T * 21]
    pub t_eff: &'a [u8],       // [T * 34]
    pub t_row: &'a [u8],       // [T]
    pub t_slot: &'a [u8],      // [T]
}

pub struct PolicyEvalOut {
    pub logits: [f32; N_ACTIONS],
    pub ew: [f32; TILES],
    /// Relative opponents `[shimocha, toimen, kamicha]` tenpai probability.
    pub opp_tenpai: [f32; 3],
    /// Combined per-tile deal-in probability `1 - prod(1 - tenpai[j] * wait[j][k])`.
    pub deal_in: [f32; TILES],
}

impl PxrWeights {
    fn trans(&self, rows77: &[f32], n: usize, base: &[f32]) -> Vec<f32> {
        let mut x = vec![0.0f32; n * D_POL];
        self.tr_in.apply_batch(rows77, n, &mut x);
        add_slice(&mut x, base);
        let mut xn = vec![0.0f32; n * D_POL];
        rms_norm_batch(&x, n, D_POL, &self.tr_ffn_norm, &mut xn);
        let mut h = vec![0.0f32; n * 2 * D_POL];
        self.tr_ffn1.apply_batch(&xn, n, &mut h);
        for v in &mut h {
            *v = gelu(*v);
        }
        let mut ffn_out = vec![0.0f32; n * D_POL];
        self.tr_ffn3.apply_batch(&h, n, &mut ffn_out);
        add_slice(&mut x, &ffn_out);
        let mut out = vec![0.0f32; n * D_POL];
        rms_norm_batch(&x, n, D_POL, &self.tr_norm, &mut out);
        out
    }

    pub fn eval_decision(&self, rs: &ReaderState, inp: &DecisionInput) -> PolicyEvalOut {
        let o = inp.observer;
        let absn: [usize; 4] = core::array::from_fn(|j| (o + j) % SEATS);
        let n = inp.n_cells;
        let bakaze = inp.ctx[0];
        let oya = inp.ctx[4];

        // ---- 1. Reader read-out ----
        let mut cells = vec![0.0f32; n * D_RD];
        let mut cell_seat = vec![0usize; n];
        let mut cell_kind = vec![-1i32; n];
        let mut cell_ago = vec![0usize; n];
        let mut disc = [[0usize; TILES]; SEATS];

        for i in 0..n {
            let ci = &inp.ci[i];
            let kc = inp.kc[i];
            let cseat = (usize::from(ci[0]) + SEATS - o) % SEATS;
            cell_seat[i] = cseat;
            cell_kind[i] = i32::from(kc);
            if kc >= 0 {
                disc[cseat][kc as usize] += 1;
            }
            let ago = (n - 1 - usize::from(ci[8])).min(NMAX - 1);
            cell_ago[i] = ago;

            let mut parts = [0.0f32; SEATS * DL_RD];
            for j in 0..SEATS {
                let src = (i * SEATS + absn[j]) * DL_RD;
                parts[j * DL_RD..(j + 1) * DL_RD].copy_from_slice(&rs.r[src..src + DL_RD]);
            }
            let dst = &mut cells[i * D_RD..(i + 1) * D_RD];
            self.cell_in.apply_vec(&parts, dst);
            let k0 = kc.max(0) as usize;
            let dora_now = inp.dora[k0];
            let facts = self.cell_facts(ci, kc, dora_now, bakaze, oya);
            add_slice(dst, &facts);
            let taken = if inp.take_step[i] >= 0 {
                let t = inp.taker[i];
                if t >= 0 {
                    (t as usize + SEATS - o) % SEATS + 1
                } else {
                    0
                }
            } else {
                0
            };
            add_slice(dst, self.cell_taken.row(taken));
            add_slice(dst, self.cell_seat.row(cseat));
            add_slice(dst, self.cell_ago.row(ago));
        }

        // Kind tokens [4, 34, D_RD]
        let mut table_tok = vec![0.0f32; TILES * D_RD];
        for k in 0..TILES {
            let dst = &mut table_tok[k * D_RD..(k + 1) * D_RD];
            add_slice(dst, self.kind_public.row(usize::from(inp.vis[k]).min(4)));
            add_slice(dst, self.kind_own.row(usize::from(inp.own[k]).min(4)));
            add_slice(dst, self.kind_dora.row(usize::from(inp.dora[k] > 0)));
            add_slice(dst, self.kind_round.row(usize::from(k as i32 == 27 + bakaze)));
            add_slice(dst, self.kind_class.row(kind_class(k)));
            add_slice(dst, self.kind_drawn.row(usize::from(k as i32 == i32::from(inp.drawn))));
        }

        let winds: [usize; 4] = core::array::from_fn(|j| (absn[j] + SEATS - (oya.rem_euclid(4) as usize)) % SEATS);
        let mut kinds = vec![0.0f32; KT * D_RD];
        for s in 0..SEATS {
            let mk = &inp.meld_k[absn[s]];
            let seat_row = self.kind_seat.row(s);
            for k in 0..TILES {
                let dst = &mut kinds[(s * TILES + k) * D_RD..(s * TILES + k + 1) * D_RD];
                dst.copy_from_slice(&table_tok[k * D_RD..(k + 1) * D_RD]);
                add_slice(dst, seat_row);
                add_slice(dst, self.kind_disc.row(disc[s][k].min(4)));
                add_slice(dst, self.kind_meld.row(usize::from(mk[k]).min(4)));
                add_slice(dst, self.kind_wind.row(usize::from(k == 27 + winds[s])));
            }
        }

        // Seat tokens [4, D_RD]
        let mut riichi_sum = 0usize;
        for &r in inp.riichi {
            riichi_sum += usize::from(r);
        }
        let mut round_tok = [0.0f32; D_RD];
        add_slice(&mut round_tok, self.round_kyoku.row(round_class(inp.ctx)));
        add_slice(&mut round_tok, self.round_honba.row(inp.ctx[2].clamp(0, 5) as usize));
        add_slice(
            &mut round_tok,
            self.round_kyotaku.row(((inp.ctx[3] as usize) + riichi_sum).min(5)),
        );
        add_slice(&mut round_tok, self.round_live.row(usize::from(inp.live).min(4)));

        let scores: [i32; 4] = core::array::from_fn(|j| inp.ctx[5 + absn[j]] - 1000 * i32::from(inp.riichi[absn[j]]));
        let mut seats = vec![0.0f32; SEATS * D_RD];
        for j in 0..SEATS {
            let abs_s = absn[j];
            let dst = &mut seats[j * D_RD..(j + 1) * D_RD];
            self.seat_p.apply_vec(&rs.p[abs_s], dst);
            add_slice(dst, self.seat_riichi.row(usize::from(inp.riichi[abs_s])));
            let mt = &inp.meld_t[abs_s];
            let mf = &inp.meld_f[abs_s];
            let nmeld: usize = mt[1..].iter().map(|&x| usize::from(x)).sum();
            add_slice(dst, self.seat_melds.row(nmeld.min(4)));
            add_slice(dst, self.seat_wind.row(winds[j]));
            add_slice(dst, self.seat_obs.row(usize::from(j == 0)));
            if j == 0 {
                add_slice(dst, self.seat_dkind.row(usize::from(inp.dkind).min(3)));
            }
            add_slice(dst, self.seat_id.row(j));
            for m in 0..6 {
                let c = f32::from(mt[m]);
                if c != 0.0 {
                    axpy_f32(dst, self.meld_type.row(m), c);
                }
            }
            for m in 0..5 {
                let c = f32::from(mf[m]);
                if c != 0.0 {
                    axpy_f32(dst, self.meld_from.row(m), c);
                }
            }
            let sc_norm = [(scores[j] as f32 - 25000.0) / 10000.0];
            add_linear_vec(&sc_norm, &self.seat_score.w, dst);
            let mut rank = 0usize;
            for k in 0..SEATS {
                if scores[k] > scores[j] || (scores[k] == scores[j] && winds[k] < winds[j]) {
                    rank += 1;
                }
            }
            add_slice(dst, self.seat_rank.row(rank));
            add_slice(dst, &round_tok);
        }

        // Precompute cell-kind and token-cell bias indices
        let nk_tc = n + 1;
        let mut ck_idx = vec![0usize; n * KT];
        for i in 0..n {
            for s in 0..SEATS {
                let sb = (cell_seat[i] + SEATS - s) % SEATS;
                for k in 0..TILES {
                    let rb = rel_bucket(&self.tile_table, cell_kind[i], k as i32);
                    ck_idx[i * KT + s * TILES + k] = rb * SEATS + sb;
                }
            }
        }
        let nq_tc = KT + SEATS; // 140
        let mut tc_idx = vec![0usize; nq_tc * n];
        for q in 0..nq_tc {
            let q_type = usize::from(q >= KT);
            let q_seat = if q < KT { q / TILES } else { q - KT };
            let q_kind = if q < KT { (q % TILES) as i32 } else { -1 };
            for i in 0..n {
                let rb = rel_bucket(&self.tile_table, q_kind, cell_kind[i]);
                let sb = (q_seat + SEATS - cell_seat[i]) % SEATS;
                let rec = self.recency_lut[cell_ago[i]];
                tc_idx[q * n + i] = ((q_type * REL_BUCKETS + rb) * SEATS + sb) * RECENCY_BUCKETS + rec;
            }
        }

        // film0 + ReadLayers
        self.film0.apply(&mut cells, n, &seats, &cell_seat);
        let mut ck_bias = vec![0.0f32; H_RD * n * KT];
        let mut tc_bias = vec![0.0f32; H_RD * nq_tc * nk_tc];

        for layer in &self.rd_layers {
            layer.film.apply(&mut cells, n, &seats, &cell_seat);
            if let (Some(cr), Some(cr_tab)) = (&layer.cell_read, &layer.cell_read_bias) {
                if n > 0 {
                    for h in 0..H_RD {
                        let base = h * n * KT;
                        for idx in 0..n * KT {
                            ck_bias[base + idx] = cr_tab[ck_idx[idx] * H_RD + h];
                        }
                    }
                    cells = cr.forward(&cells, n, Some((&kinds, KT)), &ck_bias, n);
                }
            }
            // token_read: q = [kinds (136), seats (4)], kv = [cells (n), null (1)]
            let mut q_all = Vec::with_capacity(nq_tc * D_RD);
            q_all.extend_from_slice(&kinds);
            q_all.extend_from_slice(&seats);
            let mut kv_all = Vec::with_capacity(nk_tc * D_RD);
            kv_all.extend_from_slice(&cells);
            kv_all.extend_from_slice(&self.null);
            for h in 0..H_RD {
                let h_base = h * nq_tc * nk_tc;
                for q in 0..nq_tc {
                    let row_base = h_base + q * nk_tc;
                    for i in 0..n {
                        tc_bias[row_base + i] = layer.token_read_bias[tc_idx[q * n + i] * H_RD + h];
                    }
                    tc_bias[row_base + n] = 0.0; // null cell
                }
            }
            let q_after = layer.token_read.forward(&q_all, nq_tc, Some((&kv_all, nk_tc)), &tc_bias, nq_tc);

            // seat_mix per seat (4 independent sequences of 35 tokens)
            for s in 0..SEATS {
                let mut seq = Vec::with_capacity((TILES + 1) * D_RD);
                seq.extend_from_slice(&q_after[s * TILES * D_RD..(s + 1) * TILES * D_RD]);
                seq.extend_from_slice(&q_after[(KT + s) * D_RD..(KT + s + 1) * D_RD]);
                let mixed = layer.seat_mix.forward(&seq, TILES + 1, None, &layer.seat_mix_bias, TILES + 1);
                kinds[s * TILES * D_RD..(s + 1) * TILES * D_RD].copy_from_slice(&mixed[..TILES * D_RD]);
                seats[s * D_RD..(s + 1) * D_RD].copy_from_slice(&mixed[TILES * D_RD..(TILES + 1) * D_RD]);
            }
        }

        let mut kinds_norm = vec![0.0f32; KT * D_RD];
        let mut seats_norm = vec![0.0f32; SEATS * D_RD];
        rms_norm_batch(&kinds, KT, D_RD, &self.rd_norm, &mut kinds_norm);
        rms_norm_batch(&seats, SEATS, D_RD, &self.rd_seat_norm, &mut seats_norm);

        // ---- 2. Auxiliary heads: expected wall (ew), opponent tenpai & wait deal-in ----
        let unseen: [usize; TILES] = core::array::from_fn(|k| 4usize.saturating_sub(usize::from(inp.vis[k]) + usize::from(inp.own[k])));
        let unseen_tot: usize = unseen.iter().sum::<usize>().min(136);
        let mut eh = [0.0f32; TILES];
        let mut opp_tenpai = [0.0f32; 3];
        let mut opp_wait = [[0.0f32; TILES]; 3];

        for j in 0..3 {
            let melds_j = usize::from(inp.melds_opp[j]).min(4);
            let opp_kinds = &kinds_norm[(1 + j) * TILES * D_RD..(2 + j) * TILES * D_RD];
            // mean over 34 kinds for tenpai head
            let mut mean_k = [0.0f32; D_RD];
            for k in 0..TILES {
                let kr = &opp_kinds[k * D_RD..(k + 1) * D_RD];
                add_slice(&mut mean_k, kr);
                // cnt head + hypergeometric prior
                let mut cnt_l = [0.0f32; 5];
                self.rd_cnt.apply_vec(kr, &mut cnt_l);
                let h_base = ((unseen[k] * 137 + unseen_tot) * 5 + melds_j) * 5;
                for c in 0..5 {
                    cnt_l[c] += self.hyper_table[h_base + c];
                }
                softmax_inplace(&mut cnt_l);
                eh[k] += cnt_l[1] + 2.0 * cnt_l[2] + 3.0 * cnt_l[3] + 4.0 * cnt_l[4];

                // wait head
                let mut wl = [0.0f32; 1];
                self.rd_wait.apply_vec(kr, &mut wl);
                opp_wait[j][k] = sigmoid(wl[0]);
            }
            let inv34 = 1.0 / (TILES as f32);
            for v in &mut mean_k {
                *v *= inv34;
            }
            let mut th = [0.0f32; D_RD];
            self.rd_ten0.apply_vec(&mean_k, &mut th);
            for v in &mut th {
                *v = gelu(*v);
            }
            let mut tl = [0.0f32; 1];
            self.rd_ten2.apply_vec(&th, &mut tl);
            opp_tenpai[j] = sigmoid(tl[0]);
        }

        let mut ew = [0.0f32; TILES];
        let mut deal_in = [0.0f32; TILES];
        for k in 0..TILES {
            ew[k] = (unseen[k] as f32 - eh[k]).max(0.0);
            let mut safe = 1.0f32;
            for j in 0..3 {
                safe *= (1.0 - opp_tenpai[j] * opp_wait[j][k]).clamp(0.0, 1.0);
            }
            deal_in[k] = (1.0 - safe).clamp(0.0, 1.0);
        }

        // ---- 3. Policy inputs ----
        const ROW_IN: usize = 21;
        const DP_F: usize = 56;
        const ROW_F: usize = ROW_IN + DP_F; // 77
        let mut rows = vec![0.0f32; N_SLOTS * ROW_F];
        for s in 0..N_SLOTS {
            let src = &inp.rows[s * ROW_IN..(s + 1) * ROW_IN];
            let dst = &mut rows[s * ROW_F..(s + 1) * ROW_F];
            dst[..ROW_IN].copy_from_slice(src);
            if src[2] > 0.0 {
                let mut uk = 0.0f32;
                let eff = &inp.eff_after[s * TILES..(s + 1) * TILES];
                for k in 0..TILES {
                    if eff[k] != 0 {
                        uk += ew[k];
                    }
                }
                dst[6] = uk / 20.0;
            } else {
                dst[6] = 0.0;
            }
            dst[ROW_IN..ROW_F].copy_from_slice(&inp.dp_rows[s * DP_F..(s + 1) * DP_F]);
        }

        const OWN_F: usize = 19 + 2 * ROW_F; // 173
        let mut own_in_buf = vec![0.0f32; TILES * OWN_F];
        for k in 0..TILES {
            let dst = &mut own_in_buf[k * OWN_F..(k + 1) * OWN_F];
            dst[..19].copy_from_slice(&inp.own_static[k * 19..(k + 1) * 19]);
            dst[19..19 + ROW_F].copy_from_slice(&rows[k * ROW_F..(k + 1) * ROW_F]);
            let red_s = match k {
                4 => Some(34),
                13 => Some(35),
                22 => Some(36),
                _ => None,
            };
            if let Some(rs_idx) = red_s {
                dst[19 + ROW_F..OWN_F].copy_from_slice(&rows[rs_idx * ROW_F..(rs_idx + 1) * ROW_F]);
            }
        }

        const GLOB_F: usize = 35 + N_REACT * 5 + N_REACT * 6 + 13 + 4; // 162
        let mut glob_in_buf = [0.0f32; GLOB_F];
        glob_in_buf[..35].copy_from_slice(inp.glob_pre);
        for r in 0..N_REACT {
            let src = &inp.react[r * 5..(r + 1) * 5];
            let dst = &mut glob_in_buf[35 + r * 5..35 + (r + 1) * 5];
            dst.copy_from_slice(src);
            if src[4] > 0.0 {
                let mut uk = 0.0f32;
                let eff = &inp.react_eff[r * TILES..(r + 1) * TILES];
                for k in 0..TILES {
                    if eff[k] != 0 {
                        uk += ew[k];
                    }
                }
                dst[2] = uk / 20.0;
            } else {
                dst[2] = 0.0;
            }
        }
        glob_in_buf[85..145].copy_from_slice(inp.react_hv);
        for i in 0..13 {
            glob_in_buf[145 + i] = f32::from(inp.legal[108 + i]);
        }
        glob_in_buf[158..162].copy_from_slice(inp.dp_hand);

        // Hand tokens [35, D_POL]
        let mut t = vec![0.0f32; (TILES + 1) * D_POL];
        self.own_in.apply_batch(&own_in_buf, TILES, &mut t[..TILES * D_POL]);
        for k in 0..TILES {
            add_slice(&mut t[k * D_POL..(k + 1) * D_POL], self.kind_emb.row(kind_class(k)));
        }
        self.glob_in.apply_vec(&glob_in_buf, &mut t[TILES * D_POL..(TILES + 1) * D_POL]);

        // 2 hand blocks
        for l in 0..2 {
            let mut bias = self.hand_rel_bias[l].clone();
            let hd = &self.hand_data[l];
            for i in 0..TILES {
                for j in 0..TILES {
                    let base = 4 * (i * TILES + j);
                    let f4 = [
                        f32::from(inp.hand_rel[base]),
                        f32::from(inp.hand_rel[base + 1]),
                        f32::from(inp.hand_rel[base + 2]),
                        f32::from(inp.hand_rel[base + 3]),
                    ];
                    if f4[0] != 0.0 || f4[1] != 0.0 || f4[2] != 0.0 || f4[3] != 0.0 {
                        for h in 0..H_POL {
                            let w = &hd.w[h * 4..(h + 1) * 4];
                            bias[(h * 35 + i) * 35 + j] += w[0] * f4[0] + w[1] * f4[1] + w[2] * f4[2] + w[3] * f4[3];
                        }
                    }
                }
            }
            t = self.hand_blocks[l].forward(&t, TILES + 1, None, &bias, TILES + 1);
        }

        // ---- 4. 175-token main blocks ----
        let mut z = vec![0.0f32; N_TOK * D_POL];
        z[..(TILES + 1) * D_POL].copy_from_slice(&t);
        self.ro_kind.apply_batch(
            &kinds_norm,
            KT,
            &mut z[(TILES + 1) * D_POL..(TILES + 1 + KT) * D_POL],
        );
        let seat_off = (TILES + 1 + KT) * D_POL;
        self.ro_seat.apply_batch(&seats_norm, SEATS, &mut z[seat_off..seat_off + SEATS * D_POL]);
        for j in 0..3 {
            let dst = &mut z[seat_off + (j + 1) * D_POL..seat_off + (j + 2) * D_POL];
            add_linear_vec(&inp.seat5[j * 5..(j + 1) * 5], &self.seat5.w, dst);
        }

        for r in 0..4 {
            let nq_out = if r == 3 { TILES + 1 } else { N_TOK };
            z = self.blocks[r].forward(&z, N_TOK, None, &self.blocks_bias[r], nq_out);
        }

        let mut tn = vec![0.0f32; (TILES + 1) * D_POL];
        rms_norm_batch(&z, TILES + 1, D_POL, &self.pol_norm, &mut tn);
        let tile = &tn[..TILES * D_POL];
        let g = &tn[TILES * D_POL..(TILES + 1) * D_POL];

        // ---- 5. Heads ----
        let mut logits = [NEG; N_ACTIONS];

        // Discards (0..37) & Riichi (37..74)
        let mut disc_base = vec![0.0f32; N_SLOTS * D_POL];
        let call0 = self.tr_call.row(0);
        for s in 0..N_SLOTS {
            let k = SLOT_KINDS[s];
            let dst = &mut disc_base[s * D_POL..(s + 1) * D_POL];
            dst.copy_from_slice(&tile[k * D_POL..(k + 1) * D_POL]);
            add_slice(dst, call0);
        }
        let zt = self.trans(&rows, N_SLOTS, &disc_base);
        let mut tmp1 = [0.0f32; 1];
        for s in 0..N_SLOTS {
            let zr = &zt[s * D_POL..(s + 1) * D_POL];
            self.b_head.apply_vec(zr, &mut tmp1);
            logits[s] = tmp1[0];
            self.r_head.apply_vec(zr, &mut tmp1);
            logits[37 + s] = tmp1[0];
        }

        // Kans (74..108)
        for k in 0..TILES {
            self.kan_head.apply_vec(&tile[k * D_POL..(k + 1) * D_POL], &mut tmp1);
            logits[74 + k] = tmp1[0];
        }

        // Global actions: tsumo, kyushu, pass, ron, daiminkan (108..113)
        self.glob_head.apply_vec(g, &mut logits[108..113]);

        // Calls: chi (113..119) & pon (119..121)
        let nt = inp.t_row.len();
        if nt > 0 {
            let mut trows_pad = vec![0.0f32; nt * ROW_F];
            let mut tbase = vec![0.0f32; nt * D_POL];
            for i in 0..nt {
                let dst = &mut trows_pad[i * ROW_F..i * ROW_F + ROW_IN];
                dst.copy_from_slice(&inp.t_rows[i * ROW_IN..(i + 1) * ROW_IN]);
                let mut uk = 0.0f32;
                let eff = &inp.t_eff[i * TILES..(i + 1) * TILES];
                for k in 0..TILES {
                    if eff[k] != 0 {
                        uk += ew[k];
                    }
                }
                dst[6] = uk / 20.0;

                let trow = usize::from(inp.t_row[i]);
                let tslot = usize::from(inp.t_slot[i]);
                let ck = if trow < 6 { 1 + trow / 2 } else { 4 };
                let bd = &mut tbase[i * D_POL..(i + 1) * D_POL];
                let k = SLOT_KINDS[tslot];
                bd.copy_from_slice(&tile[k * D_POL..(k + 1) * D_POL]);
                add_slice(bd, self.tr_call.row(ck));
            }
            let zc = self.trans(&trows_pad, nt, &tbase);
            let mut bc = vec![0.0f32; nt];
            for i in 0..nt {
                self.b_head.apply_vec(&zc[i * D_POL..(i + 1) * D_POL], &mut tmp1);
                bc[i] = tmp1[0];
            }
            let mut mx = [-1e30f32; N_CALL];
            for i in 0..nt {
                let r = usize::from(inp.t_row[i]);
                let v = bc[i] / self.tau;
                if v > mx[r] {
                    mx[r] = v;
                }
            }
            let mut denom = [0.0f32; N_CALL];
            let mut ex = vec![0.0f32; nt];
            for i in 0..nt {
                let r = usize::from(inp.t_row[i]);
                let v = (bc[i] / self.tau - mx[r]).exp();
                ex[i] = v;
                denom[r] += v;
            }
            let mut pooled = vec![0.0f32; N_CALL * D_POL];
            for i in 0..nt {
                let r = usize::from(inp.t_row[i]);
                let w = if denom[r] > 0.0 { ex[i] / denom[r] } else { 0.0 };
                if w > 0.0 {
                    axpy_f32(&mut pooled[r * D_POL..(r + 1) * D_POL], &zc[i * D_POL..(i + 1) * D_POL], w);
                }
            }
            let mut cm_in = [0.0f32; 2 * D_POL];
            let mut cm_hid = [0.0f32; D_POL];
            cm_in[..D_POL].copy_from_slice(g);
            for r in 0..N_CALL {
                if inp.legal[113 + r] == 0 {
                    continue;
                }
                cm_in[D_POL..].copy_from_slice(&pooled[r * D_POL..(r + 1) * D_POL]);
                self.call_mlp0.apply_vec(&cm_in, &mut cm_hid);
                for v in &mut cm_hid {
                    *v = gelu(*v);
                }
                self.call_mlp2.apply_vec(&cm_hid, &mut tmp1);
                logits[113 + r] = tmp1[0];
            }
        }

        // Mask illegal actions
        for i in 0..N_ACTIONS {
            if inp.legal[i] == 0 {
                logits[i] = NEG;
            }
        }

        PolicyEvalOut {
            logits,
            ew,
            opp_tenpai,
            deal_in,
        }
    }
}

#[cfg(test)]
mod shape_tests {
    use super::*;

    #[test]
    fn checks_kernel_layout_and_bias_before_use() {
        let mut sd = HashMap::new();
        sd.insert("head.weight".into(), Tensor { shape: vec![2, 3], data: vec![0.; 6] });
        sd.insert("head.bias".into(), Tensor { shape: vec![2], data: vec![0.] });
        assert!(LinearW::from_sd(&sd, "head", true, [2, 3]).is_err());
        assert!(LinearW::from_sd(&sd, "head", false, [3, 2]).is_err());
        assert!(EmbW::from_sd(&sd, "head", [0, 3]).is_err());
        let w = LinearW::from_sd(&sd, "head", false, [2, 3]).unwrap();
        assert!(w.split_cols(&[1, 1]).is_err());
    }
}
