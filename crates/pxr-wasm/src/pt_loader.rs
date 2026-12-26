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

const MODEL_BYTES: usize = 256 * 1024 * 1024;
const MAX_RANK: usize = 8;

fn bytes_at(b: &[u8], off: usize, n: usize) -> Result<&[u8], String> {
    let end = off.checked_add(n).ok_or("Invalid archive range")?;
    b.get(off..end).ok_or_else(|| "Truncated checkpoint".into())
}

fn read_u16_le(b: &[u8], off: usize) -> Result<u16, String> {
    Ok(u16::from_le_bytes(
        bytes_at(b, off, 2)?.try_into().map_err(|_| "u16")?,
    ))
}

fn read_u32_le(b: &[u8], off: usize) -> Result<u32, String> {
    Ok(u32::from_le_bytes(
        bytes_at(b, off, 4)?.try_into().map_err(|_| "u32")?,
    ))
}

fn read_i32_le(b: &[u8], off: usize) -> Result<i32, String> {
    Ok(read_u32_le(b, off)? as i32)
}

fn short_string(b: &[u8]) -> Result<String, String> {
    if b.len() > 1024 {
        return Err("Checkpoint string too long".into());
    }
    Ok(std::str::from_utf8(b)
        .map_err(|_| "Invalid UTF-8")?
        .to_owned())
}

/// Only the single-disk, stored, unencrypted subset used by PyTorch.
fn parse_zip_entries(bytes: &[u8]) -> Result<HashMap<String, &[u8]>, String> {
    if !(22..=MODEL_BYTES).contains(&bytes.len()) {
        return Err("Invalid checkpoint size".into());
    }
    let eocd = (bytes.len().saturating_sub(65557)..=bytes.len() - 22)
        .rev()
        .find(|&p| &bytes[p..p + 4] == b"PK\x05\x06")
        .ok_or("ZIP directory missing")?;
    let tail = &bytes[eocd..];
    let count = read_u16_le(tail, 10)? as usize;
    if !(1..=4096).contains(&count)
        || read_u32_le(tail, 4)? != 0
        || read_u16_le(tail, 8)? as usize != count
        || tail.len() != 22 + read_u16_le(tail, 20)? as usize
    {
        return Err("Invalid ZIP directory".into());
    }
    let cd_offset = read_u32_le(tail, 16)? as usize;
    let mut dir = bytes_at(&bytes[..eocd], cd_offset, read_u32_le(tail, 12)? as usize)?;
    let mut entries = HashMap::with_capacity(count);
    let mut spans = Vec::with_capacity(count);
    for _ in 0..count {
        let h = bytes_at(dir, 0, 46)?;
        let flags = read_u16_le(h, 8)?;
        let size = read_u32_le(h, 20)?;
        if &h[..4] != b"PK\x01\x02"
            || flags & !0x808 != 0
            || read_u16_le(h, 10)? != 0
            || size != read_u32_le(h, 24)?
            || read_u16_le(h, 34)? != 0
        {
            return Err("Expected a stored PyTorch ZIP entry".into());
        }
        let n = read_u16_le(h, 28)? as usize;
        let name = bytes_at(dir, 46, n)?;
        let key = short_string(name)?;
        let next = 46 + n + read_u16_le(h, 30)? as usize + read_u16_le(h, 32)? as usize;
        dir = dir.get(next..).ok_or("Truncated ZIP directory")?;
        let start = read_u32_le(h, 42)? as usize;
        let local = bytes[..cd_offset]
            .get(start..)
            .ok_or("Invalid ZIP local offset")?;
        let l = bytes_at(local, 0, 30)?;
        // With bit 3 the data descriptor carries sizes after the payload.
        if &l[..4] != b"PK\x03\x04"
            || read_u16_le(l, 6)? != flags
            || read_u16_le(l, 8)? != 0
            || read_u16_le(l, 26)? as usize != n
            || n == 0
            || bytes_at(local, 30, n)? != name
            || (flags & 8 == 0 && (read_u32_le(l, 18)? != size || read_u32_le(l, 22)? != size))
        {
            return Err("ZIP header mismatch".into());
        }
        let offset = 30 + n + read_u16_le(l, 28)? as usize;
        let payload = bytes_at(local, offset, size as usize)?;
        // The checked subslice is entirely before the central directory.
        spans.push((start, start + offset + payload.len()));
        if entries.insert(key, payload).is_some() {
            return Err("Duplicate ZIP name".into());
        }
    }
    spans.sort_unstable();
    if !dir.is_empty() || spans.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err("Invalid ZIP spans".into());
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
        Val::Int(n) => usize::try_from(*n).ok(),
        _ => None,
    }
}

fn val_as_usize_vec(v: &Val) -> Option<Vec<usize>> {
    match v {
        Val::Tuple(xs) | Val::List(xs) if xs.len() <= MAX_RANK => {
            xs.iter().map(val_as_usize).collect()
        }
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

// Check each newly formed container before it can be nested or cloned.
// Account for repeated memo reads as well as writes, including strings.
fn charge(val: &Val, depth: u8, budget: &mut usize) -> Result<(), String> {
    if depth > 24 {
        return Err("Checkpoint metadata nested too deeply".into());
    }
    let strings = match val {
        Val::Str(s) => s.len(),
        Val::Global(a, b)
        | Val::Storage { dtype: a, key: b }
        | Val::TensorMeta {
            dtype: a, key: b, ..
        } => a.len() + b.len(),
        _ => 0,
    };
    *budget = budget
        .checked_sub(128 + strings)
        .ok_or("Checkpoint metadata limit exceeded")?;
    match val {
        Val::List(v) | Val::Tuple(v) => {
            for child in v {
                charge(child, depth + 1, budget)?;
            }
        }
        Val::Dict(v) => {
            for (k, x) in v {
                charge(k, depth + 1, budget)?;
                charge(x, depth + 1, budget)?;
            }
        }
        _ => (),
    }
    Ok(())
}

fn parse_pickle(data: &[u8]) -> Result<Val, String> {
    if data.len() > 4 * 1024 * 1024 {
        return Err("Checkpoint metadata too large".into());
    }
    let mut budget = 32 * 1024 * 1024;
    let mut ops = 0;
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
        let s = short_string(&data[start..*p])?;
        *p += 1; // skip '\n'
        Ok(s)
    };

    while pos < data.len() {
        ops += 1;
        if ops > 100_000 || stack.len() > 8192 || memo.len() > 16384 {
            return Err("Pickle limits exceeded".into());
        }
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
                if stack.len() != 1 || pos != data.len() {
                    return Err("Invalid pickle end".into());
                }
                return stack
                    .pop()
                    .ok_or_else(|| "Empty pickle stack at STOP".into());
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
                let arr: [u8; 8] = bytes_at(data, pos, 8)?.try_into().map_err(|_| "f64")?;
                pos += 8;
                stack.push(Val::Float(f64::from_be_bytes(arr)));
            }
            b'X' => {
                // BINUNICODE (u32 len)
                let n = read_u32_le(data, pos)? as usize;
                pos += 4;
                let s = short_string(bytes_at(data, pos, n)?)?;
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
                let s = short_string(bytes_at(data, pos, n)?)?;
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
                    charge(top, 0, &mut budget)?;
                    memo.insert(idx, top.clone());
                }
            }
            b'r' => {
                // LONG_BINPUT
                let idx = read_u32_le(data, pos)?;
                pos += 4;
                if let Some(top) = stack.last() {
                    charge(top, 0, &mut budget)?;
                    memo.insert(idx, top.clone());
                }
            }
            0x94 => {
                // MEMOIZE
                let idx = memo.len() as u32;
                if let Some(top) = stack.last() {
                    charge(top, 0, &mut budget)?;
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
                    .ok_or_else(|| format!("Missing pickle memo {idx}"))?;
                charge(v, 0, &mut budget)?;
                stack.push(v.clone());
            }
            b'j' => {
                // LONG_BINGET
                let idx = read_u32_le(data, pos)?;
                pos += 4;
                let v = memo
                    .get(&idx)
                    .ok_or_else(|| format!("Missing pickle memo {idx}"))?;
                charge(v, 0, &mut budget)?;
                stack.push(v.clone());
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
                                let storage_offset =
                                    val_as_usize(&xs[1]).ok_or("Invalid storage offset")?;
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
                return Err(format!(
                    "Unsupported pickle opcode 0x{other:02x} at byte {}",
                    pos - 1
                ));
            }
        }
        if matches!(op, 0x85..=0x87 | b't' | b'l' | b'a' | b'e' | b's' | b'u') {
            charge(stack.last().ok_or("Missing container")?, 0, &mut budget)?;
        }
    }
    Err("Pickle stream ended without STOP opcode".into())
}

fn read_f32_storage(
    raw: &[u8],
    offset: usize,
    shape: &[usize],
    strides: &[usize],
    remaining: &mut usize,
) -> Result<Vec<f32>, String> {
    if raw.len() % 4 != 0
        || shape.len() != strides.len()
        || shape.len() > MAX_RANK
        || shape.contains(&0)
    {
        return Err("Invalid storage metadata".into());
    }
    let mut numel = 1usize;
    let mut last = offset;
    let mut contiguous = true;
    for (&dim, &st) in shape.iter().zip(strides).rev() {
        contiguous &= dim == 1 || st == numel;
        numel = numel.checked_mul(dim).ok_or("Tensor shape overflow")?;
        last = (dim - 1)
            .checked_mul(st)
            .and_then(|v| last.checked_add(v))
            .ok_or("Invalid stride")?;
    }
    if last >= raw.len() / 4 {
        return Err("Storage out of bounds".into());
    }
    *remaining = remaining
        .checked_sub(numel)
        .ok_or("Total tensor limit exceeded")?;
    let mut out = Vec::new();
    out.try_reserve_exact(numel)
        .map_err(|_| "Tensor allocation failed")?;
    // All coordinates are nonnegative and bounded by the checked last index.
    if contiguous {
        for chunk in raw[offset * 4..(last + 1) * 4].chunks_exact(4) {
            out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
    } else {
        let mut coord = [0usize; MAX_RANK];
        for _ in 0..numel {
            let mut idx = offset;
            for d in 0..shape.len() {
                idx += coord[d] * strides[d];
            }
            let b = idx * 4;
            out.push(f32::from_le_bytes([
                raw[b],
                raw[b + 1],
                raw[b + 2],
                raw[b + 3],
            ]));
            for d in (0..shape.len()).rev() {
                coord[d] += 1;
                if coord[d] < shape[d] {
                    break;
                }
                coord[d] = 0;
            }
        }
    }
    if out.iter().any(|x| !x.is_finite()) {
        return Err("Non-finite weight".into());
    }
    Ok(out)
}

/// Load all float32 tensors from a PyTorch `.pt` checkpoint buffer.
/// Accepts either `{ "model": OrderedDict(...) }` or a bare `OrderedDict(...)` state dict.
pub fn load_pt_state_dict(bytes: &[u8]) -> Result<HashMap<String, Tensor>, String> {
    let entries = parse_zip_entries(bytes)?;
    let mut pickles = entries
        .iter()
        .filter(|(k, _)| k.ends_with("/data.pkl") || k.as_str() == "data.pkl");
    let (pkl_name, &pkl_bytes) = pickles
        .next()
        .ok_or_else(|| "PyTorch archive missing data.pkl".to_string())?;
    if pickles.next().is_some() {
        return Err("Multiple data.pkl entries".into());
    }
    let prefix = pkl_name.strip_suffix("data.pkl").unwrap_or("");
    let root = parse_pickle(pkl_bytes)?;

    let model_pairs = match root {
        Val::Dict(mut pairs) => {
            let mut keys = pairs
                .iter()
                .enumerate()
                .filter(|(_, (k, _))| matches!(k, Val::Str(s) if s == "model"));
            if let Some((idx, _)) = keys.next() {
                if keys.next().is_some() {
                    return Err("Duplicate model".into());
                }
                match pairs.swap_remove(idx).1 {
                    Val::Dict(inner) => inner,
                    _ => return Err("Invalid model dictionary".into()),
                }
            } else {
                pairs
            }
        }
        _ => return Err("Expected top-level dict in PyTorch checkpoint".into()),
    };

    let mut remaining = MODEL_BYTES / 4;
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
                return Err(format!(
                    "Unsupported tensor dtype {dtype} for {name} (expected FloatStorage)"
                ));
            }
            let data_path = format!("{prefix}data/{key}");
            let raw = entries
                .get(&data_path)
                .ok_or_else(|| format!("Missing storage entry {data_path} for tensor {name}"))?;
            let data = read_f32_storage(raw, storage_offset, &shape, &strides, &mut remaining)?;
            if out.insert(name, Tensor { shape, data }).is_some() {
                return Err("Duplicate model tensor".into());
            }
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
    fn checks_ranges_and_joint_storage_budget() {
        assert!(bytes_at(&[], usize::MAX, 1).is_err());
        let raw: Vec<_> = [1.0f32, 2.0, 3.0, 4.0]
            .into_iter()
            .flat_map(f32::to_le_bytes)
            .collect();
        let mut left = 4;
        assert!(read_f32_storage(&raw, 0, &[2, 2], &[1], &mut left).is_err());
        assert!(read_f32_storage(&raw, 2, &[2], &[usize::MAX], &mut left).is_err());
        assert!(read_f32_storage(&raw, 1, &[2, 2], &[2, 1], &mut left).is_err());
        assert_eq!(
            read_f32_storage(&raw, 0, &[2, 2], &[1, 2], &mut left).unwrap(),
            vec![1., 3., 2., 4.]
        );
        assert!(read_f32_storage(&raw, 0, &[1], &[1], &mut left).is_err());
    }

    #[test]
    fn metadata_limits_are_checked_before_copying() {
        let mut val = Val::Int(1);
        for _ in 0..25 {
            val = Val::Tuple(vec![val]);
        }
        assert!(charge(&val, 0, &mut 100_000).is_err());
        assert!(charge(&Val::Str("unit".into()), 0, &mut 128).is_err());
    }

    #[test]
    fn loads_real_pxr_7m_checkpoint_if_present() {
        let Ok(path) = std::env::var("PXR_MODEL_PATH") else {
            return;
        };
        let bytes = std::fs::read(path).expect("read PXR_MODEL_PATH");
        let sd = load_pt_state_dict(&bytes).expect("load pxr_7M_v1.2.pt");
        assert_eq!(sd.len(), 288);
        assert_eq!(sd["rd.k_null"].shape, vec![4, 32]);
        assert_eq!(sd["blocks.3.ffn.down.weight"].shape, vec![256, 704]);
        assert_eq!(sd["call_mlp.2.bias"].shape, vec![1]);
    }
}
