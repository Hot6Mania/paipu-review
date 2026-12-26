//! Minimal zero-dependency PyTorch `.pt` (uncompressed ZIP + pickle v2) loader
//! for official `ShintaroMinami/pxr-mahjong` checkpoints (`pxr_7M_v1.2.pt`).

use std::collections::HashMap;

#[derive(Debug, Clone)]
pub struct Tensor {
    pub shape: Vec<usize>,
    pub data: Vec<f32>,
}

impl Tensor {
    pub fn numel(&self) -> usize {
        self.data.len()
    }
}

fn read_u16_le(b: &[u8], off: usize) -> Result<u16, String> {
    if off + 2 > b.len() {
        return Err("Unexpected EOF reading u16".into());
    }
    Ok(u16::from_le_bytes([b[off], b[off + 1]]))
}

fn read_u32_le(b: &[u8], off: usize) -> Result<u32, String> {
    if off + 4 > b.len() {
        return Err("Unexpected EOF reading u32".into());
    }
    Ok(u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]))
}

fn read_i32_le(b: &[u8], off: usize) -> Result<i32, String> {
    if off + 4 > b.len() {
        return Err("Unexpected EOF reading i32".into());
    }
    Ok(i32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]]))
}

/// Parse uncompressed ZIP entries into a map of `entry_name -> &[u8]`.
fn parse_zip_entries<'a>(bytes: &'a [u8]) -> Result<HashMap<String, &'a [u8]>, String> {
    if bytes.len() < 22 {
        return Err("File too small to be a PyTorch ZIP archive".into());
    }
    // Scan backwards for End of Central Directory signature PK\x05\x06
    let search_start = bytes.len().saturating_sub(65558);
    let mut eocd = None;
    for pos in (search_start..=bytes.len() - 22).rev() {
        if &bytes[pos..pos + 4] == b"PK\x05\x06" {
            eocd = Some(pos);
            break;
        }
    }
    let eocd = eocd.ok_or_else(|| "Invalid PyTorch .pt file: ZIP EOCD signature not found".to_string())?;
    let total_entries = read_u16_le(bytes, eocd + 10)? as usize;
    let cd_offset = read_u32_le(bytes, eocd + 16)? as usize;

    let mut entries = HashMap::with_capacity(total_entries);
    let mut pos = cd_offset;
    for _ in 0..total_entries {
        if pos + 46 > bytes.len() || &bytes[pos..pos + 4] != b"PK\x01\x02" {
            return Err("Corrupt ZIP central directory header".into());
        }
        let method = read_u16_le(bytes, pos + 10)?;
        let comp_size = read_u32_le(bytes, pos + 20)? as usize;
        let name_len = read_u16_le(bytes, pos + 28)? as usize;
        let extra_len = read_u16_le(bytes, pos + 30)? as usize;
        let comment_len = read_u16_le(bytes, pos + 32)? as usize;
        let local_off = read_u32_le(bytes, pos + 42)? as usize;
        if pos + 46 + name_len > bytes.len() {
            return Err("Truncated ZIP entry name".into());
        }
        let name = String::from_utf8_lossy(&bytes[pos + 46..pos + 46 + name_len]).into_owned();
        pos += 46 + name_len + extra_len + comment_len;

        if method != 0 {
            return Err(format!(
                "Unsupported ZIP compression method {method} for {name} (expected uncompressed PyTorch .pt)"
            ));
        }
        if local_off + 30 > bytes.len() || &bytes[local_off..local_off + 4] != b"PK\x03\x04" {
            return Err(format!("Corrupt ZIP local header for {name}"));
        }
        let l_name_len = read_u16_le(bytes, local_off + 26)? as usize;
        let l_extra_len = read_u16_le(bytes, local_off + 28)? as usize;
        let data_start = local_off + 30 + l_name_len + l_extra_len;
        let data_end = data_start.saturating_add(comp_size);
        if data_end > bytes.len() {
            return Err(format!("Truncated ZIP data for {name}"));
        }
        entries.insert(name, &bytes[data_start..data_end]);
    }
    Ok(entries)
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
enum Val {
    Mark,
    None,
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Tuple(Vec<Val>),
    List(Vec<Val>),
    Dict(Vec<(Val, Val)>),
    Global(String, String),
    Storage {
        dtype: String,
        key: String,
    },
    TensorMeta {
        key: String,
        dtype: String,
        storage_offset: usize,
        shape: Vec<usize>,
        strides: Vec<usize>,
    },
}

fn val_as_usize(v: &Val) -> Option<usize> {
    match v {
        Val::Int(n) if *n >= 0 => Some(*n as usize),
        _ => None,
    }
}

fn val_as_usize_vec(v: &Val) -> Option<Vec<usize>> {
    match v {
        Val::Tuple(xs) | Val::List(xs) => xs.iter().map(val_as_usize).collect(),
        _ => None,
    }
}

fn pop_to_mark(stack: &mut Vec<Val>) -> Result<Vec<Val>, String> {
    let idx = stack
        .iter()
        .rposition(|v| matches!(v, Val::Mark))
        .ok_or_else(|| "Pickle stack underflow looking for MARK".to_string())?;
    let items = stack.split_off(idx + 1);
    stack.pop(); // remove Mark
    Ok(items)
}

fn parse_pickle(data: &[u8]) -> Result<Val, String> {
    let mut pos = 0usize;
    let mut stack: Vec<Val> = Vec::with_capacity(256);
    let mut memo: HashMap<u32, Val> = HashMap::with_capacity(4096);

    let read_line = |p: &mut usize| -> Result<String, String> {
        let start = *p;
        while *p < data.len() && data[*p] != b'\n' {
            *p += 1;
        }
        if *p >= data.len() {
            return Err("Unexpected EOF reading pickle line".into());
        }
        let s = String::from_utf8_lossy(&data[start..*p]).into_owned();
        *p += 1; // skip '\n'
        Ok(s)
    };

    while pos < data.len() {
        let op = data[pos];
        pos += 1;
        match op {
            0x80 => {
                // PROTO
                if pos >= data.len() {
                    return Err("EOF after PROTO".into());
                }
                pos += 1;
            }
            0x95 => {
                // FRAME (protocol 4)
                if pos + 8 > data.len() {
                    return Err("EOF after FRAME".into());
                }
                pos += 8;
            }
            b'.' => {
                // STOP
                return stack.pop().ok_or_else(|| "Empty pickle stack at STOP".into());
            }
            b'(' => stack.push(Val::Mark),
            b'N' => stack.push(Val::None),
            0x88 => stack.push(Val::Bool(true)),  // NEWTRUE
            0x89 => stack.push(Val::Bool(false)), // NEWFALSE
            b'K' => {
                // BININT1
                if pos >= data.len() {
                    return Err("EOF after BININT1".into());
                }
                stack.push(Val::Int(i64::from(data[pos])));
                pos += 1;
            }
            b'M' => {
                // BININT2
                let v = read_u16_le(data, pos)?;
                pos += 2;
                stack.push(Val::Int(i64::from(v)));
            }
            b'J' => {
                // BININT (i32)
                let v = read_i32_le(data, pos)?;
                pos += 4;
                stack.push(Val::Int(i64::from(v)));
            }
            b'G' => {
                // BINFLOAT (f64 big-endian)
                if pos + 8 > data.len() {
                    return Err("EOF after BINFLOAT".into());
                }
                let arr: [u8; 8] = data[pos..pos + 8].try_into().unwrap();
                pos += 8;
                stack.push(Val::Float(f64::from_be_bytes(arr)));
            }
            b'X' => {
                // BINUNICODE (u32 len)
                let n = read_u32_le(data, pos)? as usize;
                pos += 4;
                if pos + n > data.len() {
                    return Err("EOF in BINUNICODE".into());
                }
                let s = String::from_utf8_lossy(&data[pos..pos + n]).into_owned();
                pos += n;
                stack.push(Val::Str(s));
            }
            0x8c => {
                // SHORT_BINUNICODE (u8 len)
                if pos >= data.len() {
                    return Err("EOF after SHORT_BINUNICODE".into());
                }
                let n = data[pos] as usize;
                pos += 1;
                if pos + n > data.len() {
                    return Err("EOF in SHORT_BINUNICODE".into());
                }
                let s = String::from_utf8_lossy(&data[pos..pos + n]).into_owned();
                pos += n;
                stack.push(Val::Str(s));
            }
            b'}' => stack.push(Val::Dict(Vec::new())),
            b']' => stack.push(Val::List(Vec::new())),
            b')' => stack.push(Val::Tuple(Vec::new())),
            0x85 => {
                // TUPLE1
                let a = stack.pop().ok_or("Underflow TUPLE1")?;
                stack.push(Val::Tuple(vec![a]));
            }
            0x86 => {
                // TUPLE2
                let b = stack.pop().ok_or("Underflow TUPLE2")?;
                let a = stack.pop().ok_or("Underflow TUPLE2")?;
                stack.push(Val::Tuple(vec![a, b]));
            }
            0x87 => {
                // TUPLE3
                let c = stack.pop().ok_or("Underflow TUPLE3")?;
                let b = stack.pop().ok_or("Underflow TUPLE3")?;
                let a = stack.pop().ok_or("Underflow TUPLE3")?;
                stack.push(Val::Tuple(vec![a, b, c]));
            }
            b't' => {
                // TUPLE
                let items = pop_to_mark(&mut stack)?;
                stack.push(Val::Tuple(items));
            }
            b'l' => {
                // LIST
                let items = pop_to_mark(&mut stack)?;
                stack.push(Val::List(items));
            }
            b'a' => {
                // APPEND
                let v = stack.pop().ok_or("Underflow APPEND")?;
                if let Some(Val::List(xs)) = stack.last_mut() {
                    xs.push(v);
                } else {
                    return Err("APPEND target not a list".into());
                }
            }
            b'e' => {
                // APPENDS
                let items = pop_to_mark(&mut stack)?;
                if let Some(Val::List(xs)) = stack.last_mut() {
                    xs.extend(items);
                } else {
                    return Err("APPENDS target not a list".into());
                }
            }
            b's' => {
                // SETITEM
                let v = stack.pop().ok_or("Underflow SETITEM")?;
                let k = stack.pop().ok_or("Underflow SETITEM")?;
                if let Some(Val::Dict(d)) = stack.last_mut() {
                    d.push((k, v));
                } else {
                    return Err("SETITEM target not a dict".into());
                }
            }
            b'u' => {
                // SETITEMS
                let items = pop_to_mark(&mut stack)?;
                if items.len() % 2 != 0 {
                    return Err("Odd item count in SETITEMS".into());
                }
                if let Some(Val::Dict(d)) = stack.last_mut() {
                    let mut it = items.into_iter();
                    while let (Some(k), Some(v)) = (it.next(), it.next()) {
                        d.push((k, v));
                    }
                } else {
                    return Err("SETITEMS target not a dict".into());
                }
            }
            b'q' => {
                // BINPUT
                if pos >= data.len() {
                    return Err("EOF after BINPUT".into());
                }
                let idx = u32::from(data[pos]);
                pos += 1;
                if let Some(top) = stack.last() {
                    memo.insert(idx, top.clone());
                }
            }
            b'r' => {
                // LONG_BINPUT
                let idx = read_u32_le(data, pos)?;
                pos += 4;
                if let Some(top) = stack.last() {
                    memo.insert(idx, top.clone());
                }
            }
            0x94 => {
                // MEMOIZE
                let idx = memo.len() as u32;
                if let Some(top) = stack.last() {
                    memo.insert(idx, top.clone());
                }
            }
            b'h' => {
                // BINGET
                if pos >= data.len() {
                    return Err("EOF after BINGET".into());
                }
                let idx = u32::from(data[pos]);
                pos += 1;
                let v = memo
                    .get(&idx)
                    .cloned()
                    .ok_or_else(|| format!("Missing pickle memo {idx}"))?;
                stack.push(v);
            }
            b'j' => {
                // LONG_BINGET
                let idx = read_u32_le(data, pos)?;
                pos += 4;
                let v = memo
                    .get(&idx)
                    .cloned()
                    .ok_or_else(|| format!("Missing pickle memo {idx}"))?;
                stack.push(v);
            }
            b'c' => {
                // GLOBAL: module\nname\n
                let m = read_line(&mut pos)?;
                let n = read_line(&mut pos)?;
                stack.push(Val::Global(m, n));
            }
            0x93 => {
                // STACK_GLOBAL
                let n = match stack.pop() {
                    Some(Val::Str(s)) => s,
                    _ => return Err("STACK_GLOBAL name not str".into()),
                };
                let m = match stack.pop() {
                    Some(Val::Str(s)) => s,
                    _ => return Err("STACK_GLOBAL module not str".into()),
                };
                stack.push(Val::Global(m, n));
            }
            b'Q' => {
                // BINPERSID
                let pid = stack.pop().ok_or("Underflow BINPERSID")?;
                let val = match pid {
                    Val::Tuple(ref xs) if xs.len() >= 3 => {
                        let tag = match &xs[0] {
                            Val::Str(s) => s.as_str(),
                            _ => "",
                        };
                        let dtype = match &xs[1] {
                            Val::Global(_, n) => n.clone(),
                            _ => String::new(),
                        };
                        let key = match &xs[2] {
                            Val::Str(s) => s.clone(),
                            _ => String::new(),
                        };
                        if tag == "storage" {
                            Val::Storage { dtype, key }
                        } else {
                            Val::None
                        }
                    }
                    _ => Val::None,
                };
                stack.push(val);
            }
            b'R' => {
                // REDUCE
                let args = stack.pop().ok_or("Underflow REDUCE args")?;
                let func = stack.pop().ok_or("Underflow REDUCE func")?;
                let out = match (&func, &args) {
                    (Val::Global(m, n), _) if m == "collections" && n == "OrderedDict" => {
                        Val::Dict(Vec::new())
                    }
                    (Val::Global(m, n), Val::Tuple(xs))
                        if m == "torch._utils" && n == "_rebuild_tensor_v2" && xs.len() >= 4 =>
                    {
                        match &xs[0] {
                            Val::Storage { dtype, key } => {
                                let storage_offset = val_as_usize(&xs[1]).unwrap_or(0);
                                let shape = val_as_usize_vec(&xs[2])
                                    .ok_or("Invalid tensor shape in _rebuild_tensor_v2")?;
                                let strides = val_as_usize_vec(&xs[3])
                                    .ok_or("Invalid tensor strides in _rebuild_tensor_v2")?;
                                Val::TensorMeta {
                                    key: key.clone(),
                                    dtype: dtype.clone(),
                                    storage_offset,
                                    shape,
                                    strides,
                                }
                            }
                            _ => return Err("Tensor rebuild missing storage".into()),
                        }
                    }
                    _ => Val::None,
                };
                stack.push(out);
            }
            b'b' => {
                // BUILD: pop state, leave target object on stack
                let _state = stack.pop().ok_or("Underflow BUILD")?;
            }
            other => {
                return Err(format!("Unsupported pickle opcode 0x{other:02x} at byte {}", pos - 1));
            }
        }
    }
    Err("Pickle stream ended without STOP opcode".into())
}

fn read_f32_storage(raw: &[u8], offset: usize, shape: &[usize], strides: &[usize]) -> Result<Vec<f32>, String> {
    let total_floats = raw.len() / 4;
    let numel: usize = shape.iter().product();
    if numel == 0 {
        return Ok(Vec::new());
    }
    // Check if contiguous row-major
    let mut expected_stride = 1usize;
    let mut contiguous = true;
    for (&dim, &st) in shape.iter().rev().zip(strides.iter().rev()) {
        if dim > 1 && st != expected_stride {
            contiguous = false;
            break;
        }
        expected_stride *= dim;
    }
    if contiguous {
        if offset + numel > total_floats {
            return Err(format!(
                "Storage slice out of bounds: offset={offset}, numel={numel}, total={total_floats}"
            ));
        }
        let mut out = Vec::with_capacity(numel);
        let base = offset * 4;
        for i in 0..numel {
            let b = base + i * 4;
            out.push(f32::from_le_bytes([raw[b], raw[b + 1], raw[b + 2], raw[b + 3]]));
        }
        return Ok(out);
    }
    // General strided read
    let mut out = Vec::with_capacity(numel);
    let ndim = shape.len();
    let mut coord = vec![0usize; ndim];
    for _ in 0..numel {
        let mut idx = offset;
        for d in 0..ndim {
            idx += coord[d] * strides[d];
        }
        if idx >= total_floats {
            return Err("Strided storage read out of bounds".into());
        }
        let b = idx * 4;
        out.push(f32::from_le_bytes([raw[b], raw[b + 1], raw[b + 2], raw[b + 3]]));
        for d in (0..ndim).rev() {
            coord[d] += 1;
            if coord[d] < shape[d] {
                break;
            }
            coord[d] = 0;
        }
    }
    Ok(out)
}

/// Load all float32 tensors from a PyTorch `.pt` checkpoint buffer.
/// Accepts either `{ "model": OrderedDict(...) }` or a bare `OrderedDict(...)` state dict.
pub fn load_pt_state_dict(bytes: &[u8]) -> Result<HashMap<String, Tensor>, String> {
    let entries = parse_zip_entries(bytes)?;
    let (pkl_name, &pkl_bytes) = entries
        .iter()
        .find(|(k, _)| k.ends_with("/data.pkl") || k.as_str() == "data.pkl")
        .ok_or_else(|| "PyTorch archive missing data.pkl".to_string())?;
    let prefix = pkl_name.strip_suffix("data.pkl").unwrap_or("");
    let root = parse_pickle(pkl_bytes)?;

    let model_pairs = match root {
        Val::Dict(pairs) => {
            if let Some((_, Val::Dict(inner))) = pairs
                .iter()
                .find(|(k, _)| matches!(k, Val::Str(s) if s == "model"))
            {
                inner.clone()
            } else {
                pairs
            }
        }
        _ => return Err("Expected top-level dict in PyTorch checkpoint".into()),
    };

    let mut out = HashMap::with_capacity(model_pairs.len());
    for (k, v) in model_pairs {
        let name = match k {
            Val::Str(s) => s,
            _ => continue,
        };
        if let Val::TensorMeta {
            key,
            dtype,
            storage_offset,
            shape,
            strides,
        } = v
        {
            if dtype != "FloatStorage" {
                return Err(format!("Unsupported tensor dtype {dtype} for {name} (expected FloatStorage)"));
            }
            let data_path = format!("{prefix}data/{key}");
            let raw = entries
                .get(&data_path)
                .ok_or_else(|| format!("Missing storage entry {data_path} for tensor {name}"))?;
            let data = read_f32_storage(raw, storage_offset, &shape, &strides)?;
            out.insert(name, Tensor { shape, data });
        }
    }
    if out.is_empty() {
        return Err("No tensors found in PyTorch checkpoint".into());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_real_pxr_7m_checkpoint_if_present() {
        let path = "/home/uyu/.gemini/antigravity-cli/brain/01e694fb-be6d-4540-9f13-29a987f8e6b7/scratch/pxr_7M_v1.2.pt";
        let Ok(bytes) = std::fs::read(path) else {
            return;
        };
        let sd = load_pt_state_dict(&bytes).expect("load pxr_7M_v1.2.pt");
        assert_eq!(sd.len(), 288);
        assert_eq!(sd["rd.k_null"].shape, vec![4, 32]);
        assert_eq!(sd["blocks.3.ffn.down.weight"].shape, vec![256, 704]);
        assert_eq!(sd["call_mlp.2.bias"].shape, vec![1]);
    }
}
