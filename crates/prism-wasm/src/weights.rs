//! Exact parser for DJL `Block.saveParameters` `weights.bin` and `model.json`
//! supporting both `epsilon-prism-v2` (4P, e.g. v760) and `epsilon-prism-v3` (3P, e.g. u3-v413).

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct ModelJson {
    pub architecture: String,
    #[serde(rename = "inputSchema")]
    pub input_schema: String,
    #[serde(rename = "headSchema")]
    pub head_schema: String,
    pub shape: ShapeJson,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ShapeJson {
    pub hidden: usize,
    pub ffn: usize,
    pub gate: usize,
    pub depth: usize,
    #[serde(default)]
    pub frontier: bool,
    #[serde(default)]
    pub typed: Option<TypedShapeJson>,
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
    Typed {
        context: Vec<f32>,
        tile: Vec<f32>,
    },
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

fn read_u16_be(bytes: &[u8], cur: &mut usize) -> Result<u16, String> {
    if *cur + 2 > bytes.len() {
        return Err("Unexpected EOF reading u16".into());
    }
    let v = u16::from_be_bytes([bytes[*cur], bytes[*cur + 1]]);
    *cur += 2;
    Ok(v)
}

fn read_u32_be(bytes: &[u8], cur: &mut usize) -> Result<u32, String> {
    if *cur + 4 > bytes.len() {
        return Err("Unexpected EOF reading u32".into());
    }
    let v = u32::from_be_bytes([
        bytes[*cur],
        bytes[*cur + 1],
        bytes[*cur + 2],
        bytes[*cur + 3],
    ]);
    *cur += 4;
    Ok(v)
}

fn read_u64_be(bytes: &[u8], cur: &mut usize) -> Result<u64, String> {
    if *cur + 8 > bytes.len() {
        return Err("Unexpected EOF reading u64".into());
    }
    let mut arr = [0u8; 8];
    arr.copy_from_slice(&bytes[*cur..*cur + 8]);
    *cur += 8;
    Ok(u64::from_be_bytes(arr))
}

fn read_utf(bytes: &[u8], cur: &mut usize) -> Result<String, String> {
    let len = read_u16_be(bytes, cur)? as usize;
    if *cur + len > bytes.len() {
        return Err("Unexpected EOF reading utf string".into());
    }
    let s = std::str::from_utf8(&bytes[*cur..*cur + len])
        .map_err(|e| format!("Invalid UTF-8 in weights.bin: {e}"))?
        .to_string();
    *cur += len;
    Ok(s)
}

/// Extract all `NDAR` float32 tensors in exact DJL registration order from `weights.bin`.
pub fn parse_djl_tensors(bytes: &[u8]) -> Result<Vec<TensorData>, String> {
    let magic = b"\x00\x04NDAR";
    let mut tensors = Vec::new();
    let mut pos = 0usize;

    while pos + magic.len() <= bytes.len() {
        let Some(rel) = bytes[pos..].windows(magic.len()).position(|w| w == magic) else {
            break;
        };
        let mut cur = pos + rel + magic.len();
        let _ver = read_u32_be(bytes, &mut cur)?;
        if cur >= bytes.len() {
            return Err("Unexpected EOF after NDAR version".into());
        }
        let has_name = bytes[cur];
        cur += 1;
        let name = if has_name != 0 {
            read_utf(bytes, &mut cur)?
        } else {
            String::new()
        };
        let _fmt = read_utf(bytes, &mut cur)?;
        let dtype = read_utf(bytes, &mut cur)?;
        if dtype != "FLOAT32" {
            return Err(format!("Unsupported tensor dtype '{dtype}' for '{name}'"));
        }
        let ndim = read_u32_be(bytes, &mut cur)? as usize;
        let mut shape = Vec::with_capacity(ndim);
        let mut elems = 1usize;
        for _ in 0..ndim {
            let dim = read_u64_be(bytes, &mut cur)? as usize;
            shape.push(dim);
            elems = elems.saturating_mul(dim);
        }
        let layout_len = read_u32_be(bytes, &mut cur)? as usize;
        cur += layout_len * 2;
        if cur >= bytes.len() {
            return Err("Unexpected EOF reading byte order".into());
        }
        let byte_order = bytes[cur];
        cur += 1;
        let data_bytes = read_u32_be(bytes, &mut cur)? as usize;
        if data_bytes != elems * 4 || cur + data_bytes > bytes.len() {
            return Err(format!(
                "Tensor '{name}' byte length mismatch: expected {}, got {}",
                elems * 4,
                data_bytes
            ));
        }
        let mut data = Vec::with_capacity(elems);
        let raw = &bytes[cur..cur + data_bytes];
        if byte_order == b'<' {
            for chunk in raw.chunks_exact(4) {
                data.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
        } else {
            for chunk in raw.chunks_exact(4) {
                data.push(f32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
            }
        }
        cur += data_bytes;
        tensors.push(TensorData { name, shape, data });
        pos = cur;
    }

    if tensors.is_empty() {
        return Err("No DJL NDAR tensors found in weights.bin".into());
    }
    Ok(tensors)
}

struct TensorCursor {
    tensors: Vec<TensorData>,
    idx: usize,
}

impl TensorCursor {
    fn next(&mut self, expected_name: &str) -> Result<TensorData, String> {
        if self.idx >= self.tensors.len() {
            return Err(format!(
                "weights.bin ended early; expected tensor '{expected_name}'"
            ));
        }
        let t = self.tensors[self.idx].clone();
        if t.name != expected_name {
            return Err(format!(
                "Tensor order mismatch at #{}: expected '{expected_name}', found '{}' {:?}",
                self.idx, t.name, t.shape
            ));
        }
        self.idx += 1;
        Ok(t)
    }
}

fn take_ffn(
    cur: &mut TensorCursor,
    norm_name: &str,
    up_name: &str,
    down_name: &str,
) -> Result<FfnWeights, String> {
    let norm = cur.next(norm_name)?;
    let up = cur.next(up_name)?;
    let up_bias = cur.next(&format!("{up_name}Bias"))?;
    let down = cur.next(down_name)?;
    let down_bias = cur.next(&format!("{down_name}Bias"))?;
    let width = up.shape[0];
    Ok(FfnWeights {
        norm: norm.data,
        up: up.data,
        up_bias: up_bias.data,
        down: down.data,
        down_bias: down_bias.data,
        width,
    })
}

pub fn load_prism_weights(model_json_str: &str, weights_bytes: &[u8]) -> Result<PrismWeights, String> {
    let meta: ModelJson =
        serde_json::from_str(model_json_str).map_err(|e| format!("Invalid model.json: {e}"))?;
    let is_3p = match meta.input_schema.as_str() {
        "eeeb4f583cd2b92a" => false,
        "f22b982987b2d084" => true,
        other => {
            return Err(format!(
                "Unsupported Prism inputSchema '{other}' (supported: 4P eeeb4f583cd2b92a, 3P f22b982987b2d084)"
            ))
        }
    };

    let hidden = meta.shape.hidden;
    let heads = hidden / 32;
    let attention = heads * 16;
    let gate = meta.shape.gate;
    let depth = meta.shape.depth;
    let typed = meta.shape.typed.clone();
    let has_reread = typed.as_ref().map(|t| t.reread).unwrap_or(false);

    let tensors = parse_djl_tensors(weights_bytes)?;
    let mut cur = TensorCursor { tensors, idx: 0 };

    let take_emb = |cur: &mut TensorCursor, suffix: &str| -> Result<TokenEmbWeights, String> {
        let table = cur.next(&format!("table{suffix}"))?;
        let project = cur.next(&format!("project{suffix}"))?;
        let project_bias = cur.next(&format!("project{suffix}Bias"))?;
        Ok(TokenEmbWeights {
            dim: table.shape[1],
            in_w: project.shape[1],
            table: table.data,
            project: project.data,
            project_bias: project_bias.data,
        })
    };

    let emb_g = take_emb(&mut cur, "G")?;
    let emb_p = take_emb(&mut cur, "P")?;
    let emb_t = take_emb(&mut cur, "T")?;
    let emb_e = take_emb(&mut cur, "E")?;

    let mut encoders = Vec::with_capacity(depth);
    for layer in 0..depth {
        let attn_norm = cur.next("attentionNorm")?.data;
        let qkv = cur.next("qkv")?.data;
        let qkv_bias = cur.next("qkvBias")?.data;
        let relation = cur.next("relation")?.data;
        let output = cur.next("output")?.data;
        let output_bias = cur.next("outputBias")?.data;
        let ffn = if typed.is_some() && layer >= 1 {
            let context = take_ffn(&mut cur, "contextNorm", "contextUp", "contextDown")?;
            let tile = take_ffn(&mut cur, "tileNorm", "tileUp", "tileDown")?;
            LayerFfn::Typed { context, tile }
        } else {
            LayerFfn::Shared(take_ffn(&mut cur, "ffnNorm", "up", "down")?)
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
            context: cur.next("contextGain")?.data,
            tile: cur.next("tileGain")?.data,
        }
    } else {
        FinalNormWeights::Shared(cur.next("gain")?.data)
    };

    let cand_table = cur.next("table")?;
    let cand_proj = cur.next("project")?;
    let cand_proj_bias = cur.next("projectBias")?;
    let cand_tile_entry = cur.next("tileEntry")?;
    let cand_q_norm = cur.next("queryNorm")?;
    let cand_q = cur.next("query")?;
    let cand_q_bias = cur.next("queryBias")?;
    let cand_kv = cur.next("keyValue")?;
    let cand_kv_bias = cur.next("keyValueBias")?;
    let cand_ck = cur.next("codeKey")?;
    let cand_cv = cur.next("codeValue")?;
    let cand_out = cur.next("output")?;
    let cand_out_bias = cur.next("outputBias")?;
    let cand_ffn = take_ffn(&mut cur, "ffnNorm", "up", "down")?;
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
        let query_norm = cur.next("queryNorm")?.data;
        let query = cur.next("query")?.data;
        let query_bias = cur.next("queryBias")?.data;
        let event_norm = cur.next("eventNorm")?.data;
        let kv = cur.next("keyValue")?.data;
        let kv_bias = cur.next("keyValueBias")?.data;
        let ck = cur.next("codeKey")?;
        let cv = cur.next("codeValue")?;
        let output = cur.next("output")?.data;
        let output_bias = cur.next("outputBias")?.data;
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
        norm: cur.next("norm")?.data,
        hidden: cur.next("hidden")?.data,
        hidden_bias: cur.next("hiddenBias")?.data,
        output: cur.next("output")?.data,
        exact: cur.next("exact")?.data,
    };

    let g_norm = cur.next("norm")?.data;
    let g_hidden = cur.next("hidden")?.data;
    let g_hidden_bias = cur.next("hiddenBias")?.data;
    let g_kind_offset = cur.next("kindOffset")?;
    let g_exact_proj = cur.next("exactProjection")?;
    let g_output = cur.next("output")?.data;
    let g_output_bias = cur.next("outputBias")?.data;
    let g_exact_output = cur.next("exactOutput")?.data;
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
        tenpai: cur.next("tenpai")?.data,
        tenpai_bias: cur.next("tenpaiBias")?.data,
        shanten: cur.next("shanten")?.data,
        shanten_bias: cur.next("shantenBias")?.data,
        danger_seat: cur.next("dangerSeat")?.data,
        danger_tile: cur.next("dangerTile")?.data,
        danger_bias: cur.next("dangerBias")?.data[0],
        waits_seat: cur.next("waitsSeat")?.data,
        waits_tile: cur.next("waitsTile")?.data,
        waits_bias: cur.next("waitsBias")?.data[0],
        danger_points_seat: cur.next("dangerPointsSeat")?.data,
        danger_points_tile: cur.next("dangerPointsTile")?.data,
        danger_points_bias: cur.next("dangerPointsBias")?.data[0],
    };

    // Remaining 5 tensors are OutcomeHeads (training-only auxiliary head), skipped cleanly.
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
