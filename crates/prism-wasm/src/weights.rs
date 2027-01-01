//! Exact parser for DJL `Block.saveParameters` `weights.bin` and `model.json`
//! supporting `epsilon-prism-v2` (4P, e.g. v760), `epsilon-prism-v3` (3P, e.g. u3-v413),
//! and `epsilon-prism-v4` (4P v4.0 Attack / Balance / Defence).

use serde::Deserialize;

use crate::v4::{load_v4_weights, V4PrismWeights, V4Shape};

#[derive(Debug, Clone, Deserialize)]
pub struct ModelJson {
    pub architecture: String,
    #[serde(rename = "inputSchema")]
    pub input_schema: String,
    #[serde(rename = "headSchema", default)]
    pub head_schema: String,
    pub shape: ShapeJson,
    #[serde(default)]
    pub reward: Option<RewardJson>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RewardJson {
    pub unit: String,
    pub scale: f64,
    pub ranks: Vec<f64>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ShapeJson {
    #[serde(default)]
    pub hidden: usize,
    #[serde(default)]
    pub ffn: usize,
    #[serde(default)]
    pub gate: usize,
    #[serde(default)]
    pub depth: usize,
    #[serde(default)]
    pub frontier: bool,
    #[serde(default)]
    pub typed: Option<TypedShapeJson>,
    // v4-specific shape fields
    #[serde(default)]
    pub networks: usize,
    #[serde(default)]
    pub candidate: usize,
    #[serde(default)]
    pub product: usize,
    #[serde(default)]
    pub river: usize,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TypedShapeJson {
    pub tile: usize,
    pub context: usize,
    pub candidate: usize,
    pub reread: bool,
}

#[derive(Debug, Clone)]
pub struct TensorData {
    pub name: String,
    pub shape: Vec<usize>,
    pub data: Vec<f32>,
}

impl TensorData {
    pub fn len(&self) -> usize {
        self.data.len()
    }
}

#[derive(Debug, Clone)]
pub struct FfnWeights {
    pub norm: Vec<f32>,      // [H]
    pub up: Vec<f32>,        // [F, H]
    pub up_bias: Vec<f32>,   // [F]
    pub down: Vec<f32>,      // [H, F]
    pub down_bias: Vec<f32>, // [H]
    pub width: usize,
}

#[derive(Debug, Clone)]
pub enum LayerFfn {
    Shared(FfnWeights),
    Typed {
        context: FfnWeights,
        tile: FfnWeights,
    },
}

#[derive(Debug, Clone)]
pub struct EncoderWeights {
    pub attn_norm: Vec<f32>,   // [H]
    pub qkv: Vec<f32>,         // [3*A, H]
    pub qkv_bias: Vec<f32>,    // [3*A]
    pub relation: Vec<f32>,    // [112, heads]
    pub output: Vec<f32>,      // [H, A]
    pub output_bias: Vec<f32>, // [H]
    pub ffn: LayerFfn,
}

#[derive(Debug, Clone)]
pub enum FinalNormWeights {
    Shared(Vec<f32>),
    Typed { context: Vec<f32>, tile: Vec<f32> },
}

#[derive(Debug, Clone)]
pub struct CandidateWeights {
    pub table: Vec<f32>,        // [rows, 8]
    pub project: Vec<f32>,      // [H, in_w]
    pub project_bias: Vec<f32>, // [H]
    pub tile_entry: Vec<f32>,   // [H, H]
    pub query_norm: Vec<f32>,   // [H]
    pub query: Vec<f32>,        // [A, H]
    pub query_bias: Vec<f32>,   // [A]
    pub kv: Vec<f32>,           // [2*A, H]
    pub kv_bias: Vec<f32>,      // [2*A]
    pub code_key: Vec<f32>,     // [codes, A]
    pub code_value: Vec<f32>,   // [codes, A]
    pub output: Vec<f32>,       // [H, A]
    pub output_bias: Vec<f32>,  // [H]
    pub ffn: FfnWeights,
    pub proj_in_w: usize,
}

#[derive(Debug, Clone)]
pub struct RereadWeights {
    pub query_norm: Vec<f32>,  // [H]
    pub query: Vec<f32>,       // [A, H]
    pub query_bias: Vec<f32>,  // [A]
    pub event_norm: Vec<f32>,  // [H]
    pub kv: Vec<f32>,          // [2*A, H]
    pub kv_bias: Vec<f32>,     // [2*A]
    pub code_key: Vec<f32>,    // [code_rows, A]
    pub code_value: Vec<f32>,  // [code_rows, A]
    pub output: Vec<f32>,      // [H, A]
    pub output_bias: Vec<f32>, // [H]
    pub code_rows: usize,
}

#[derive(Debug, Clone)]
pub struct DiscardValueWeights {
    pub norm: Vec<f32>,        // [H]
    pub hidden: Vec<f32>,      // [G, H]
    pub hidden_bias: Vec<f32>, // [G]
    pub output: Vec<f32>,      // [G]
    pub exact: Vec<f32>,       // [8]
}

#[derive(Debug, Clone)]
pub struct ValueGraphWeights {
    pub norm: Vec<f32>,             // [H]
    pub hidden: Vec<f32>,           // [G, 3*H]
    pub hidden_bias: Vec<f32>,      // [G]
    pub kind_offset: Vec<f32>,      // [K, G]
    pub exact_projection: Vec<f32>, // [K, G, E]
    pub output: Vec<f32>,           // [K, G]
    pub output_bias: Vec<f32>,      // [K]
    pub exact_output: Vec<f32>,     // [K, E]
    pub gate_kinds: usize,
    pub exact_width: usize,
}

#[derive(Debug, Clone)]
pub struct ReadingWeights {
    pub tenpai: Vec<f32>,             // [1, H]
    pub tenpai_bias: Vec<f32>,        // [1]
    pub shanten: Vec<f32>,            // [4, H]
    pub shanten_bias: Vec<f32>,       // [4]
    pub danger_seat: Vec<f32>,        // [64, H]
    pub danger_tile: Vec<f32>,        // [64, H]
    pub danger_bias: f32,             // [1]
    pub waits_seat: Vec<f32>,         // [64, H]
    pub waits_tile: Vec<f32>,         // [64, H]
    pub waits_bias: f32,              // [1]
    pub danger_points_seat: Vec<f32>, // [64, H]
    pub danger_points_tile: Vec<f32>, // [64, H]
    pub danger_points_bias: f32,      // [1]
}

#[derive(Debug, Clone)]
pub struct TokenEmbWeights {
    pub table: Vec<f32>,        // [rows, dim]
    pub project: Vec<f32>,      // [H, in_w]
    pub project_bias: Vec<f32>, // [H]
    pub dim: usize,
    pub in_w: usize,
}

#[derive(Debug, Clone)]
pub struct PrismWeights {
    pub meta: ModelJson,
    pub is_3p: bool,
    pub hidden: usize,
    pub heads: usize,
    pub attention: usize,
    pub gate: usize,
    pub epsilon: f32,
    pub emb_g: TokenEmbWeights,
    pub emb_p: TokenEmbWeights,
    pub emb_t: TokenEmbWeights,
    pub emb_e: TokenEmbWeights,
    pub encoders: Vec<EncoderWeights>,
    pub final_norm: FinalNormWeights,
    pub candidate: CandidateWeights,
    pub reread: Option<RereadWeights>,
    pub discard_value: DiscardValueWeights,
    pub gates: ValueGraphWeights,
    pub reading: ReadingWeights,
}

#[derive(Debug, Clone)]
pub enum PrismModelWeights {
    Composed(Box<PrismWeights>),
    V4(Box<V4PrismWeights>),
}

impl PrismModelWeights {
    pub fn is_3p(&self) -> bool {
        match self {
            Self::Composed(w) => w.is_3p,
            Self::V4(_) => false,
        }
    }

    pub fn is_v4(&self) -> bool {
        matches!(self, Self::V4(_))
    }
}

#[inline]
fn f16_to_f32(bits: u16) -> f32 {
    let sign = ((bits >> 15) as u32) << 31;
    let exp = ((bits >> 10) & 0x1F) as u32;
    let mant = (bits & 0x03FF) as u32;
    if exp == 0 {
        if mant == 0 {
            return f32::from_bits(sign);
        }
        // Subnormal f16
        let mut m = mant;
        let mut e = -14i32;
        while (m & 0x0400) == 0 {
            m <<= 1;
            e -= 1;
        }
        m &= 0x03FF;
        let f_exp = ((e + 127) as u32) << 23;
        return f32::from_bits(sign | f_exp | (m << 13));
    }
    if exp == 31 {
        let f_exp = 0xFFu32 << 23;
        return f32::from_bits(sign | f_exp | (mant << 13));
    }
    let f_exp = (exp + 112) << 23;
    f32::from_bits(sign | f_exp | (mant << 13))
}

const MAX_MODEL_BYTES: usize = 256 * 1024 * 1024;
const MAX_JSON_BYTES: usize = 4 * 1024 * 1024;

fn take<'a>(bytes: &'a [u8], cur: &mut usize, size: usize) -> Result<&'a [u8], String> {
    let end = cur.checked_add(size).ok_or("Overflow in weights.bin")?;
    let raw = bytes.get(*cur..end).ok_or("Truncated weights.bin")?;
    *cur = end;
    Ok(raw)
}

fn read_u16_be(bytes: &[u8], cur: &mut usize) -> Result<u16, String> {
    Ok(u16::from_be_bytes(
        take(bytes, cur, 2)?.try_into().map_err(|_| "u16")?,
    ))
}

fn read_u32_be(bytes: &[u8], cur: &mut usize) -> Result<u32, String> {
    Ok(u32::from_be_bytes(
        take(bytes, cur, 4)?.try_into().map_err(|_| "u32")?,
    ))
}

fn read_u64_be(bytes: &[u8], cur: &mut usize) -> Result<u64, String> {
    Ok(u64::from_be_bytes(
        take(bytes, cur, 8)?.try_into().map_err(|_| "u64")?,
    ))
}

fn read_utf(bytes: &[u8], cur: &mut usize) -> Result<String, String> {
    let len = read_u16_be(bytes, cur)? as usize;
    if len > 256 {
        return Err("NDAR field too long".into());
    }
    Ok(std::str::from_utf8(take(bytes, cur, len)?)
        .map_err(|_| "Invalid NDAR UTF-8")?
        .to_owned())
}

/// Extract all `NDAR` float32 tensors in exact DJL registration order from `weights.bin`.
pub fn parse_djl_tensors(bytes: &[u8]) -> Result<Vec<TensorData>, String> {
    if bytes.len() > MAX_MODEL_BYTES {
        return Err("weights.bin too large".into());
    }
    let magic = b"\x00\x04NDAR";
    let mut tensors = Vec::new();
    let mut pos = 0usize;

    while pos + magic.len() <= bytes.len() {
        let Some(rel) = bytes[pos..].windows(magic.len()).position(|w| w == magic) else {
            break;
        };
        let mut cur = pos + rel + magic.len();
        if tensors.len() >= 4096 {
            return Err("Too many NDAR tensors".into());
        }
        if read_u32_be(bytes, &mut cur)? != 3 || take(bytes, &mut cur, 1)? != [1] {
            return Err("Expected named NDAR v3 tensor".into());
        }
        let name = read_utf(bytes, &mut cur)?;
        if read_utf(bytes, &mut cur)? != "DENSE" {
            return Err("Expected dense tensor".into());
        }
        let dtype = read_utf(bytes, &mut cur)?;
        let elem_bytes = match dtype.as_str() {
            "FLOAT32" => 4usize,
            "FLOAT16" => 2usize,
            _ => return Err(format!("Unsupported NDAR dtype: {dtype}")),
        };
        let ndim = read_u32_be(bytes, &mut cur)? as usize;
        if ndim > 8 || ndim > (bytes.len() - cur) / 8 {
            return Err("Invalid NDAR rank".into());
        }
        let mut shape = Vec::with_capacity(ndim);
        let mut elems = 1usize;
        for _ in 0..ndim {
            let dim = usize::try_from(read_u64_be(bytes, &mut cur)?)
                .map_err(|_| "Invalid NDAR dimension")?;
            if dim == 0 {
                return Err("Empty tensor".into());
            }
            elems = elems.checked_mul(dim).ok_or("NDAR shape overflow")?;
            shape.push(dim);
        }
        let layout_len = read_u32_be(bytes, &mut cur)? as usize;
        if layout_len != ndim {
            return Err("Invalid NDAR layout".into());
        }
        take(bytes, &mut cur, layout_len * 2)?;
        let byte_order = take(bytes, &mut cur, 1)?[0];
        let data_bytes = read_u32_be(bytes, &mut cur)? as usize;
        if !matches!(byte_order, b'<' | b'>') || elems.checked_mul(elem_bytes) != Some(data_bytes) {
            return Err("NDAR byte order or length mismatch".into());
        }
        let raw = take(bytes, &mut cur, data_bytes)?;
        let mut data = Vec::new();
        data.try_reserve_exact(elems)
            .map_err(|_| "Tensor allocation failed")?;
        if elem_bytes == 4 {
            if byte_order == b'<' {
                for chunk in raw.chunks_exact(4) {
                    data.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
                }
            } else {
                for chunk in raw.chunks_exact(4) {
                    data.push(f32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
                }
            }
        } else if byte_order == b'<' {
            for chunk in raw.chunks_exact(2) {
                data.push(f16_to_f32(u16::from_le_bytes([chunk[0], chunk[1]])));
            }
        } else {
            for chunk in raw.chunks_exact(2) {
                data.push(f16_to_f32(u16::from_be_bytes([chunk[0], chunk[1]])));
            }
        }
        if data.iter().any(|x| !x.is_finite()) {
            return Err("Non-finite weight".into());
        }
        tensors.push(TensorData { name, shape, data });
        pos = cur;
    }

    if tensors.is_empty() {
        return Err("No DJL NDAR tensors found in weights.bin".into());
    }
    Ok(tensors)
}

pub(crate) struct TensorCursor {
    tensors: std::vec::IntoIter<TensorData>,
    idx: usize,
}

impl TensorCursor {
    pub(crate) fn new(tensors: Vec<TensorData>) -> Self {
        Self {
            tensors: tensors.into_iter(),
            idx: 0,
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.tensors.len() == 0
    }

    pub(crate) fn remaining(&self) -> usize {
        self.tensors.len()
    }

    pub(crate) fn next(&mut self, name: &str, shape: &[usize]) -> Result<TensorData, String> {
        let t = self
            .tensors
            .next()
            .ok_or_else(|| format!("Missing tensor {name}"))?;
        if t.name != name || (t.shape != shape && !(shape == [1] && t.shape.is_empty())) {
            return Err(format!("Expected {name} {shape:?} at tensor #{}", self.idx));
        }
        self.idx += 1;
        Ok(t)
    }
}

pub(crate) fn take_ffn(
    cur: &mut TensorCursor,
    norm_name: &str,
    up_name: &str,
    down_name: &str,
    hidden: usize,
    width: usize,
) -> Result<FfnWeights, String> {
    let norm = cur.next(norm_name, &[hidden])?;
    let up = cur.next(up_name, &[width, hidden])?;
    let up_bias = cur.next(&format!("{up_name}Bias"), &[width])?;
    let down = cur.next(down_name, &[hidden, width])?;
    let down_bias = cur.next(&format!("{down_name}Bias"), &[hidden])?;
    Ok(FfnWeights {
        norm: norm.data,
        up: up.data,
        up_bias: up_bias.data,
        down: down.data,
        down_bias: down_bias.data,
        width,
    })
}

fn validate_metadata(meta: &ModelJson) -> Result<bool, String> {
    let is_3p = match (
        meta.architecture.as_str(),
        meta.input_schema.as_str(),
        meta.head_schema.as_str(),
    ) {
        ("epsilon-prism-v2", "eeeb4f583cd2b92a", "391be70aa4a7bf7b") => false,
        ("epsilon-prism-v3", "f22b982987b2d084", "396d676ebb8abdb3") => true,
        _ => return Err("Unsupported Prism schema".into()),
    };
    let s = &meta.shape;
    let width = |n: usize| (1..=8192).contains(&n);
    // Layer 0 provides events. A later layer must populate cur_fixed.
    if !(2..=32).contains(&s.depth)
        || !(32..=2048).contains(&s.hidden)
        || s.hidden % 32 != 0
        || !width(s.ffn)
        || !width(s.gate)
        || s.frontier
        || s.typed
            .as_ref()
            .is_some_and(|t| !width(t.context) || !width(t.tile) || !width(t.candidate))
    {
        return Err("Unsupported Prism shape".into());
    }
    Ok(is_3p)
}

pub fn load_any_prism_weights(
    model_json_str: &str,
    weights_bytes: &[u8],
) -> Result<PrismModelWeights, String> {
    if model_json_str.len() > MAX_JSON_BYTES {
        return Err("model.json too large".into());
    }
    let meta: ModelJson =
        serde_json::from_str(model_json_str).map_err(|e| format!("Invalid model.json: {e}"))?;
    if meta.architecture == "epsilon-prism-v4" {
        if meta.input_schema != "b65c2bd1c1cd7181" {
            return Err("Unsupported Prism v4 inputSchema".into());
        }
        let s = &meta.shape;
        let valid_w = |n: usize, step: usize| n > 0 && n <= 8192 && n % step == 0;
        if !(1..=16).contains(&s.networks)
            || !(1..=32).contains(&s.depth)
            || !valid_w(s.ffn, 64)
            || !valid_w(s.candidate, 64)
            || !valid_w(s.product, 128)
            || !valid_w(s.river, 16)
        {
            return Err("Unsupported Prism v4 shape".into());
        }
        let tensors = parse_djl_tensors(weights_bytes)?;
        let v4_shape = V4Shape {
            networks: s.networks,
            depth: s.depth,
            ffn: s.ffn,
            candidate: s.candidate,
            product: s.product,
            river: s.river,
        };
        let v4 = load_v4_weights(v4_shape, tensors)?;
        return Ok(PrismModelWeights::V4(Box::new(v4)));
    }
    let composed = load_prism_weights(model_json_str, weights_bytes)?;
    Ok(PrismModelWeights::Composed(Box::new(composed)))
}

pub fn load_prism_weights(
    model_json_str: &str,
    weights_bytes: &[u8],
) -> Result<PrismWeights, String> {
    if model_json_str.len() > MAX_JSON_BYTES {
        return Err("model.json too large".into());
    }
    let meta: ModelJson =
        serde_json::from_str(model_json_str).map_err(|e| format!("Invalid model.json: {e}"))?;
    let is_3p = validate_metadata(&meta)?;
    let hidden = meta.shape.hidden;
    let heads = hidden / 32;
    let attention = heads * 16;
    let gate = meta.shape.gate;
    let depth = meta.shape.depth;
    let typed = meta.shape.typed.as_ref();
    let has_reread = typed.is_some_and(|t| t.reread);
    let codes = if is_3p { 107 } else { 109 };
    let (kinds, exact) = if is_3p { (7, 9) } else { (6, 10) };
    let tensors = parse_djl_tensors(weights_bytes)?;
    let mut cur = TensorCursor {
        tensors: tensors.into_iter(),
        idx: 0,
    };

    // InputFormat v2/v3: token vocabularies and packed widths differ by variant.
    let take_emb = |cur: &mut TensorCursor,
                    suffix: &str,
                    rows: usize,
                    dim: usize,
                    in_w: usize|
     -> Result<TokenEmbWeights, String> {
        let table = cur.next(&format!("table{suffix}"), &[rows, dim])?;
        let project = cur.next(&format!("project{suffix}"), &[hidden, in_w])?;
        let project_bias = cur.next(&format!("project{suffix}Bias"), &[hidden])?;
        Ok(TokenEmbWeights {
            dim,
            in_w,
            table: table.data,
            project: project.data,
            project_bias: project_bias.data,
        })
    };

    let emb_g = take_emb(&mut cur, "G", if is_3p { 140 } else { 149 }, 16, 187)?;
    let emb_p = take_emb(
        &mut cur,
        "P",
        if is_3p { 222 } else { 238 },
        16,
        if is_3p { 263 } else { 248 },
    )?;
    let emb_t = take_emb(
        &mut cur,
        "T",
        if is_3p { 78 } else { 91 },
        8,
        if is_3p { 86 } else { 102 },
    )?;
    let emb_e = take_emb(&mut cur, "E", if is_3p { 157 } else { 193 }, 8, 69)?;

    let mut encoders = Vec::with_capacity(depth);
    for layer in 0..depth {
        let attn_norm = cur.next("attentionNorm", &[hidden])?.data;
        let qkv = cur.next("qkv", &[3 * attention, hidden])?.data;
        let qkv_bias = cur.next("qkvBias", &[3 * attention])?.data;
        let relation = cur.next("relation", &[112, heads])?.data;
        let output = cur.next("output", &[hidden, attention])?.data;
        let output_bias = cur.next("outputBias", &[hidden])?.data;
        let ffn = if let Some(t) = typed.filter(|_| layer >= 1) {
            let context = take_ffn(
                &mut cur,
                "contextNorm",
                "contextUp",
                "contextDown",
                hidden,
                t.context,
            )?;
            let tile = take_ffn(&mut cur, "tileNorm", "tileUp", "tileDown", hidden, t.tile)?;
            LayerFfn::Typed { context, tile }
        } else {
            LayerFfn::Shared(take_ffn(
                &mut cur,
                "ffnNorm",
                "up",
                "down",
                hidden,
                meta.shape.ffn,
            )?)
        };
        encoders.push(EncoderWeights {
            attn_norm,
            qkv,
            qkv_bias,
            relation,
            output,
            output_bias,
            ffn,
        });
    }

    let final_norm = if typed.is_some() {
        FinalNormWeights::Typed {
            context: cur.next("contextGain", &[hidden])?.data,
            tile: cur.next("tileGain", &[hidden])?.data,
        }
    } else {
        FinalNormWeights::Shared(cur.next("gain", &[hidden])?.data)
    };

    let cand_table = cur.next("table", &[if is_3p { 237 } else { 255 }, 8])?;
    let cand_proj = cur.next("project", &[hidden, 144])?;
    let cand_proj_bias = cur.next("projectBias", &[hidden])?;
    let cand_tile_entry = cur.next("tileEntry", &[hidden, hidden])?;
    let cand_q_norm = cur.next("queryNorm", &[hidden])?;
    let cand_q = cur.next("query", &[attention, hidden])?;
    let cand_q_bias = cur.next("queryBias", &[attention])?;
    let cand_kv = cur.next("keyValue", &[2 * attention, hidden])?;
    let cand_kv_bias = cur.next("keyValueBias", &[2 * attention])?;
    let cand_ck = cur.next("codeKey", &[codes, attention])?;
    let cand_cv = cur.next("codeValue", &[codes, attention])?;
    let cand_out = cur.next("output", &[hidden, attention])?;
    let cand_out_bias = cur.next("outputBias", &[hidden])?;
    let cand_ffn = take_ffn(
        &mut cur,
        "ffnNorm",
        "up",
        "down",
        hidden,
        typed.map_or(meta.shape.ffn, |t| t.candidate),
    )?;
    let candidate = CandidateWeights {
        table: cand_table.data,
        proj_in_w: cand_proj.shape[1],
        project: cand_proj.data,
        project_bias: cand_proj_bias.data,
        tile_entry: cand_tile_entry.data,
        query_norm: cand_q_norm.data,
        query: cand_q.data,
        query_bias: cand_q_bias.data,
        kv: cand_kv.data,
        kv_bias: cand_kv_bias.data,
        code_key: cand_ck.data,
        code_value: cand_cv.data,
        output: cand_out.data,
        output_bias: cand_out_bias.data,
        ffn: cand_ffn,
    };

    let reread = if has_reread {
        let query_norm = cur.next("queryNorm", &[hidden])?.data;
        let query = cur.next("query", &[attention, hidden])?.data;
        let query_bias = cur.next("queryBias", &[attention])?.data;
        let event_norm = cur.next("eventNorm", &[hidden])?.data;
        let kv = cur.next("keyValue", &[2 * attention, hidden])?.data;
        let kv_bias = cur.next("keyValueBias", &[2 * attention])?.data;
        let ck = cur.next("codeKey", &[codes + 24, attention])?;
        let cv = cur.next("codeValue", &[codes + 24, attention])?;
        let output = cur.next("output", &[hidden, attention])?.data;
        let output_bias = cur.next("outputBias", &[hidden])?.data;
        Some(RereadWeights {
            query_norm,
            query,
            query_bias,
            event_norm,
            kv,
            kv_bias,
            code_rows: ck.shape[0],
            code_key: ck.data,
            code_value: cv.data,
            output,
            output_bias,
        })
    } else {
        None
    };

    let discard_value = DiscardValueWeights {
        norm: cur.next("norm", &[hidden])?.data,
        hidden: cur.next("hidden", &[gate, hidden])?.data,
        hidden_bias: cur.next("hiddenBias", &[gate])?.data,
        output: cur.next("output", &[gate])?.data,
        exact: cur.next("exact", &[8])?.data,
    };

    let g_norm = cur.next("norm", &[hidden])?.data;
    let g_hidden = cur.next("hidden", &[gate, 3 * hidden])?.data;
    let g_hidden_bias = cur.next("hiddenBias", &[gate])?.data;
    let g_kind_offset = cur.next("kindOffset", &[kinds, gate])?;
    let g_exact_proj = cur.next("exactProjection", &[kinds, gate, exact])?;
    let g_output = cur.next("output", &[kinds, gate])?.data;
    let g_output_bias = cur.next("outputBias", &[kinds])?.data;
    let g_exact_output = cur.next("exactOutput", &[kinds, exact])?.data;
    let gates = ValueGraphWeights {
        norm: g_norm,
        hidden: g_hidden,
        hidden_bias: g_hidden_bias,
        gate_kinds: g_kind_offset.shape[0],
        exact_width: g_exact_proj.shape[2],
        kind_offset: g_kind_offset.data,
        exact_projection: g_exact_proj.data,
        output: g_output,
        output_bias: g_output_bias,
        exact_output: g_exact_output,
    };

    let reading = ReadingWeights {
        tenpai: cur.next("tenpai", &[1, hidden])?.data,
        tenpai_bias: cur.next("tenpaiBias", &[1])?.data,
        shanten: cur.next("shanten", &[4, hidden])?.data,
        shanten_bias: cur.next("shantenBias", &[4])?.data,
        danger_seat: cur.next("dangerSeat", &[64, hidden])?.data,
        danger_tile: cur.next("dangerTile", &[64, hidden])?.data,
        danger_bias: cur.next("dangerBias", &[1])?.data[0],
        waits_seat: cur.next("waitsSeat", &[64, hidden])?.data,
        waits_tile: cur.next("waitsTile", &[64, hidden])?.data,
        waits_bias: cur.next("waitsBias", &[1])?.data[0],
        danger_points_seat: cur.next("dangerPointsSeat", &[64, hidden])?.data,
        danger_points_tile: cur.next("dangerPointsTile", &[64, hidden])?.data,
        danger_points_bias: cur.next("dangerPointsBias", &[1])?.data[0],
    };

    // Some exports include five unused OutcomeHeads for training.
    if cur.tensors.len() != 0 && cur.tensors.len() != 5 {
        return Err("Unexpected trailing Prism tensors".into());
    }
    Ok(PrismWeights {
        meta,
        is_3p,
        hidden,
        heads,
        attention,
        gate,
        epsilon: 1e-6,
        emb_g,
        emb_p,
        emb_t,
        emb_e,
        encoders,
        final_norm,
        candidate,
        reread,
        discard_value,
        gates,
        reading,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layer_count_and_width_follow_inference_layout() {
        let mut m = ModelJson {
            architecture: "epsilon-prism-v2".into(),
            input_schema: "eeeb4f583cd2b92a".into(),
            head_schema: "391be70aa4a7bf7b".into(),
            reward: None,
            shape: ShapeJson {
                hidden: 256,
                gate: 256,
                ffn: 512,
                depth: 2,
                typed: None,
                frontier: false,
                networks: 0,
                candidate: 0,
                product: 0,
                river: 0,
            },
        };
        assert_eq!(validate_metadata(&m), Ok(false));
        for depth in [0, 1, usize::MAX] {
            m.shape.depth = depth;
            assert!(validate_metadata(&m).is_err());
        }
        m.shape.depth = 2;
        m.shape.hidden = 33;
        assert!(validate_metadata(&m).is_err());
    }

    #[test]
    fn checked_cursor_and_tensor_rank() {
        let mut pos = 1;
        assert!(take(&[0], &mut pos, usize::MAX).is_err());
        assert_eq!(pos, 1);
        let t = TensorData {
            name: "query".into(),
            shape: vec![2],
            data: vec![0.; 2],
        };
        let mut cursor = TensorCursor {
            tensors: vec![t].into_iter(),
            idx: 0,
        };
        assert!(cursor.next("query", &[1, 2]).is_err());
    }
}
