//! Exact FP32 forward pass and weight loader for Epsilon-Prism v4 (`epsilon-prism-v4`),
//! matching `ParallelNetwork.java`, `TransitionNetwork.java`, `RiverReader.java`,
//! `BoardFacts.java`, `BoardMix.java`, `RiverCost.java`, `CandidateLayer.java`,
//! `CandidateSegments.java`, `CandidateReread.java`, `StateProduct.java`,
//! `TransitionValue.java`, and `TileNeighborhood.java`.

use crate::model::{
    linear_vec, pack_token, rms_norm, run_encoder_layer, silu, FormatLayout, ForwardOutputs,
    SingleRowInputs, ATTN_SCALE, HEAD_WIDTH,
};
use crate::weights::{
    take_ffn, CandidateWeights, EncoderWeights, TensorCursor, TensorData, TokenEmbWeights,
};

pub const V4_HIDDEN: usize = 256;
pub const V4_HEADS: usize = 8;
pub const V4_ATTENTION: usize = V4_HEADS * HEAD_WIDTH; // 128
pub const V4_EPSILON: f32 = 1e-6;
pub const V4_TEMPERATURE: f32 = 0.002;
pub const V4_ENTRY_BOARDS: usize = 2;
pub const V4_BOARD_CHANNELS: usize = 64;
pub const V4_BOARD_FACTS_4P: usize = 23; // 11 own + 4 seats * 3 melds (CHI, PON, KAN)
pub const V4_RIVER_CELL: usize = 40;
pub const V4_RIVER_EVENT: usize = 24;
pub const V4_RIVER_TILE: usize = 14;
pub const V4_NEIGHBOR_COUNT: usize = 11;
pub const V4_TV_WIDTH: usize = 64;
pub const V4_TV_RESIDUAL: f32 = 0.5;

#[derive(Debug, Clone)]
pub struct V4Shape {
    pub networks: usize,
    pub depth: usize,
    pub ffn: usize,
    pub candidate: usize,
    pub product: usize,
    pub river: usize,
}

#[derive(Debug, Clone)]
pub struct RiverReaderWeights {
    pub event_norm: Vec<f32>,  // [256]
    pub entry: Vec<f32>,       // [24, 256]
    pub entry_bias: Vec<f32>,  // [24]
    pub tile_norm: Vec<f32>,   // [256]
    pub shared: Vec<f32>,      // [14, 256]
    pub near: Vec<f32>,        // [40, 418]
    pub near_bias: Vec<f32>,   // [40]
    pub seat_norm: Vec<f32>,   // [256]
    pub seat: Vec<f32>,        // [40, 256]
    pub round_norm: Vec<f32>,  // [256]
    pub round: Vec<f32>,       // [40, 256]
    pub tile_output: Vec<f32>, // [256, 120]
    pub seat_output: Vec<f32>, // [256, 40]
}

#[derive(Debug, Clone)]
pub struct BoardMixWeights {
    pub facts: usize,
    pub norm: Vec<f32>, // [256]
    pub down: Vec<f32>, // [64 - facts, 256]
    pub mix: Vec<f32>,  // [64, 704]
    pub up: Vec<f32>,   // [256, 64]
}

#[derive(Debug, Clone)]
pub struct RiverCostWeights {
    pub width: usize,
    pub board: Vec<f32>,      // [river, 40]
    pub board_bias: Vec<f32>, // [river]
    pub seat: Vec<f32>,       // [river, 256]
    pub seat_bias: Vec<f32>,  // [river]
    pub output: Vec<f32>,     // [256, river]
}

#[derive(Debug, Clone)]
pub struct CandidateSegmentsWeights {
    pub ukeire_river: Vec<f32>,     // [4, 256]
    pub ukeire_dora: Vec<f32>,      // [10, 256]
    pub seat_tables: [Vec<f32>; 4], // each [32, 256]
}

#[derive(Debug, Clone)]
pub struct V4RereadWeights {
    pub query_norm: Vec<f32>,  // [256]
    pub query: Vec<f32>,       // [128, 256]
    pub query_bias: Vec<f32>,  // [128]
    pub kv: Vec<f32>,          // [256, 256]
    pub kv_bias: Vec<f32>,     // [256]
    pub code_key: Vec<f32>,    // [109, 128]
    pub code_value: Vec<f32>,  // [109, 128]
    pub output: Vec<f32>,      // [256, 128]
    pub output_bias: Vec<f32>, // [256]
}

#[derive(Debug, Clone)]
pub struct StateProductWeights {
    pub width: usize,
    pub norm: Vec<f32>,    // [256]
    pub up: Vec<f32>,      // [2*product, 256]
    pub up_bias: Vec<f32>, // [2*product]
    pub state: Vec<f32>,   // [product, 512]
    pub seat: Vec<f32>,    // [2*product, 256]
    pub down: Vec<f32>,    // [256, product]
}

#[derive(Debug, Clone)]
pub struct TransitionValueWeights {
    pub direct: Vec<f32>,          // [256]
    pub projection: Vec<f32>,      // [64, 256]
    pub projection_bias: Vec<f32>, // [64]
    pub inner: [Vec<f32>; 2],      // each [64, 64]
    pub inner_bias: [Vec<f32>; 2], // each [64]
    pub outer: [Vec<f32>; 2],      // each [64, 64]
    pub outer_bias: [Vec<f32>; 2], // each [64]
    pub output: Vec<f32>,          // [64]
}

#[derive(Debug, Clone)]
pub struct V4SingleNetwork {
    pub emb_g: TokenEmbWeights,
    pub emb_p: TokenEmbWeights,
    pub emb_t: TokenEmbWeights,
    pub emb_e: TokenEmbWeights,
    pub river: RiverReaderWeights,
    pub boards: Vec<BoardMixWeights>, // ENTRY_BOARDS + depth
    pub encoders: Vec<EncoderWeights>,
    pub final_norm: Vec<f32>, // [256]
    pub river_cost: RiverCostWeights,
    pub candidate: CandidateWeights,
    pub segments: CandidateSegmentsWeights,
    pub reread: V4RereadWeights,
    pub product: StateProductWeights,
    pub value: TransitionValueWeights,
}

#[derive(Debug, Clone)]
pub struct V4PrismWeights {
    pub shape: V4Shape,
    pub networks: Vec<V4SingleNetwork>,
    /// Precomputed neighbor lists for each (tile 0..34, group 0..11)
    pub neighbors: Vec<Vec<usize>>,
    /// Precomputed 1 / sqrt(max(1, |G_g(t)|)) for RiverReader
    pub neighbor_inv_sqrt: Vec<f32>,
}

fn tile_group_of(kind: usize) -> usize {
    if kind < 9 {
        0 // MAN
    } else if kind < 18 {
        1 // PIN
    } else if kind < 27 {
        2 // SOU
    } else if kind < 31 {
        3 // WIND
    } else {
        4 // DRAGON
    }
}

fn neighborhood_contains(group: usize, tile: usize, other: usize) -> bool {
    let g_t = tile_group_of(tile);
    let g_o = tile_group_of(other);
    let together = g_t == g_o;
    let run = together && g_t < 3;
    match group {
        0 => other == tile,                                                  // SELF
        1 => run && other + 1 == tile,                                       // LEFT_ONE
        2 => run && tile + 1 == other,                                       // RIGHT_ONE
        3 => run && other + 2 == tile,                                       // LEFT_TWO
        4 => run && tile + 2 == other,                                       // RIGHT_TWO
        5 => !together && g_t < 3 && g_o < 3 && (tile % 9) == (other % 9),   // OTHER_SUITS_SAME_RANK
        6 => run,                                                            // WHOLE_SUIT
        7 => together && g_t >= 3,                                           // HONOR_FAMILY
        8 => true,                                                           // ALL
        9 => run && other + 3 == tile,                                       // LEFT_THREE
        10 => run && tile + 3 == other,                                      // RIGHT_THREE
        _ => false,
    }
}

fn build_neighbor_tables(tiles: usize) -> (Vec<Vec<usize>>, Vec<f32>) {
    let mut neighbors = Vec::with_capacity(tiles * V4_NEIGHBOR_COUNT);
    let mut inv_sqrt = Vec::with_capacity(tiles * V4_NEIGHBOR_COUNT);
    for t in 0..tiles {
        for g in 0..V4_NEIGHBOR_COUNT {
            let mut list = Vec::new();
            for o in 0..tiles {
                if neighborhood_contains(g, t, o) {
                    list.push(o);
                }
            }
            let cnt = list.len().max(1) as f32;
            inv_sqrt.push(1.0 / cnt.sqrt());
            neighbors.push(list);
        }
    }
    (neighbors, inv_sqrt)
}

pub fn load_v4_weights(
    shape: V4Shape,
    tensors: Vec<TensorData>,
) -> Result<V4PrismWeights, String> {
    let hidden = V4_HIDDEN;
    let heads = V4_HEADS;
    let attn = V4_ATTENTION;
    let others = 3usize;
    let codes = 109usize;
    let facts_n = V4_BOARD_FACTS_4P;

    let mut cur = TensorCursor::new(tensors);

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

    let take_board = |cur: &mut TensorCursor, facts: usize| -> Result<BoardMixWeights, String> {
        let norm = cur.next("norm", &[hidden])?.data;
        let down = cur.next("down", &[V4_BOARD_CHANNELS - facts, hidden])?.data;
        let mix = cur
            .next(
                "mix",
                &[V4_BOARD_CHANNELS, V4_NEIGHBOR_COUNT * V4_BOARD_CHANNELS],
            )?
            .data;
        let up = cur.next("up", &[hidden, V4_BOARD_CHANNELS])?.data;
        Ok(BoardMixWeights {
            facts,
            norm,
            down,
            mix,
            up,
        })
    };

    let mut networks = Vec::with_capacity(shape.networks);
    for _ in 0..shape.networks {
        let emb_g = take_emb(&mut cur, "G", 149, 16, 187)?;
        let emb_p = take_emb(&mut cur, "P", 199, 16, 198)?;
        let emb_t = take_emb(&mut cur, "T", 755, 8, 202)?;
        let emb_e = take_emb(&mut cur, "E", 193, 8, 69)?;

        let river = RiverReaderWeights {
            event_norm: cur.next("eventNorm", &[hidden])?.data,
            entry: cur.next("entry", &[V4_RIVER_EVENT, hidden])?.data,
            entry_bias: cur.next("entryBias", &[V4_RIVER_EVENT])?.data,
            tile_norm: cur.next("tileNorm", &[hidden])?.data,
            shared: cur.next("shared", &[V4_RIVER_TILE, hidden])?.data,
            near: cur
                .next(
                    "near",
                    &[
                        V4_RIVER_CELL,
                        V4_NEIGHBOR_COUNT * (V4_RIVER_EVENT + V4_RIVER_TILE),
                    ],
                )?
                .data,
            near_bias: cur.next("nearBias", &[V4_RIVER_CELL])?.data,
            seat_norm: cur.next("seatNorm", &[hidden])?.data,
            seat: cur.next("seat", &[V4_RIVER_CELL, hidden])?.data,
            round_norm: cur.next("roundNorm", &[hidden])?.data,
            round: cur.next("round", &[V4_RIVER_CELL, hidden])?.data,
            tile_output: cur
                .next("tileOutput", &[hidden, others * V4_RIVER_CELL])?
                .data,
            seat_output: cur.next("seatOutput", &[hidden, V4_RIVER_CELL])?.data,
        };

        let mut boards = Vec::with_capacity(V4_ENTRY_BOARDS + shape.depth);
        for _ in 0..V4_ENTRY_BOARDS {
            boards.push(take_board(&mut cur, facts_n)?);
        }

        let mut encoders = Vec::with_capacity(shape.depth);
        for _ in 0..shape.depth {
            let attn_norm = cur.next("attentionNorm", &[hidden])?.data;
            let qkv = cur.next("qkv", &[3 * attn, hidden])?.data;
            let qkv_bias = cur.next("qkvBias", &[3 * attn])?.data;
            let relation = cur.next("relation", &[112, heads])?.data;
            let output = cur.next("output", &[hidden, attn])?.data;
            let output_bias = cur.next("outputBias", &[hidden])?.data;
            let ffn = crate::weights::LayerFfn::Shared(take_ffn(
                &mut cur,
                "ffnNorm",
                "up",
                "down",
                hidden,
                shape.ffn,
            )?);
            encoders.push(EncoderWeights {
                attn_norm,
                qkv,
                qkv_bias,
                relation,
                output,
                output_bias,
                ffn,
            });
            boards.push(take_board(&mut cur, 0)?);
        }

        let final_norm = cur.next("gain", &[hidden])?.data;

        let river_cost = RiverCostWeights {
            width: shape.river,
            board: cur.next("board", &[shape.river, V4_RIVER_CELL])?.data,
            board_bias: cur.next("boardBias", &[shape.river])?.data,
            seat: cur.next("seat", &[shape.river, hidden])?.data,
            seat_bias: cur.next("seatBias", &[shape.river])?.data,
            output: cur.next("output", &[hidden, shape.river])?.data,
        };

        let cand_table = cur.next("table", &[259, 8])?;
        let cand_proj = cur.next("project", &[hidden, 152])?;
        let cand_proj_bias = cur.next("projectBias", &[hidden])?;
        let cand_tile_entry = cur.next("tileEntry", &[hidden, hidden])?;
        let cand_q_norm = cur.next("queryNorm", &[hidden])?;
        let cand_q = cur.next("query", &[attn, hidden])?;
        let cand_q_bias = cur.next("queryBias", &[attn])?;
        let cand_kv = cur.next("keyValue", &[2 * attn, hidden])?;
        let cand_kv_bias = cur.next("keyValueBias", &[2 * attn])?;
        let cand_ck = cur.next("codeKey", &[codes, attn])?;
        let cand_cv = cur.next("codeValue", &[codes, attn])?;
        let cand_out = cur.next("output", &[hidden, attn])?;
        let cand_out_bias = cur.next("outputBias", &[hidden])?;
        let cand_ffn = take_ffn(&mut cur, "ffnNorm", "up", "down", hidden, shape.candidate)?;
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

        let segments = CandidateSegmentsWeights {
            ukeire_river: cur.next("ukeireRiver", &[4, 2 * attn])?.data,
            ukeire_dora: cur.next("ukeireDora", &[10, 2 * attn])?.data,
            seat_tables: [
                cur.next("waitDiscardSafetyRiichi0", &[32, 2 * attn])?.data,
                cur.next("waitDiscardSafetyRiichi1", &[32, 2 * attn])?.data,
                cur.next("waitDiscardSafetyRiichi2", &[32, 2 * attn])?.data,
                cur.next("waitDiscardSafetyRiichi3", &[32, 2 * attn])?.data,
            ],
        };

        let reread = V4RereadWeights {
            query_norm: cur.next("queryNorm", &[hidden])?.data,
            query: cur.next("query", &[attn, hidden])?.data,
            query_bias: cur.next("queryBias", &[attn])?.data,
            kv: cur.next("keyValue", &[2 * attn, hidden])?.data,
            kv_bias: cur.next("keyValueBias", &[2 * attn])?.data,
            code_key: cur.next("codeKey", &[codes, attn])?.data,
            code_value: cur.next("codeValue", &[codes, attn])?.data,
            output: cur.next("output", &[hidden, attn])?.data,
            output_bias: cur.next("outputBias", &[hidden])?.data,
        };

        let product = StateProductWeights {
            width: shape.product,
            norm: cur.next("norm", &[hidden])?.data,
            up: cur.next("up", &[2 * shape.product, hidden])?.data,
            up_bias: cur.next("upBias", &[2 * shape.product])?.data,
            state: cur.next("state", &[shape.product, 2 * hidden])?.data,
            seat: cur.next("seat", &[2 * shape.product, hidden])?.data,
            down: cur.next("down", &[hidden, shape.product])?.data,
        };

        let direct = cur.next("direct", &[hidden])?.data;
        let projection = cur.next("projection", &[V4_TV_WIDTH, hidden])?.data;
        let projection_bias = cur.next("projectionBias", &[V4_TV_WIDTH])?.data;
        let inner0 = cur.next("inner0", &[V4_TV_WIDTH, V4_TV_WIDTH])?.data;
        let inner0_bias = cur.next("inner0Bias", &[V4_TV_WIDTH])?.data;
        let outer0 = cur.next("outer0", &[V4_TV_WIDTH, V4_TV_WIDTH])?.data;
        let outer0_bias = cur.next("outer0Bias", &[V4_TV_WIDTH])?.data;
        let inner1 = cur.next("inner1", &[V4_TV_WIDTH, V4_TV_WIDTH])?.data;
        let inner1_bias = cur.next("inner1Bias", &[V4_TV_WIDTH])?.data;
        let outer1 = cur.next("outer1", &[V4_TV_WIDTH, V4_TV_WIDTH])?.data;
        let outer1_bias = cur.next("outer1Bias", &[V4_TV_WIDTH])?.data;
        let output = cur.next("output", &[V4_TV_WIDTH])?.data;
        let value = TransitionValueWeights {
            direct,
            projection,
            projection_bias,
            inner: [inner0, inner1],
            inner_bias: [inner0_bias, inner1_bias],
            outer: [outer0, outer1],
            outer_bias: [outer0_bias, outer1_bias],
            output,
        };

        networks.push(V4SingleNetwork {
            emb_g,
            emb_p,
            emb_t,
            emb_e,
            river,
            boards,
            encoders,
            final_norm,
            river_cost,
            candidate,
            segments,
            reread,
            product,
            value,
        });
    }

    if !cur.is_empty() {
        return Err(format!(
            "Unexpected trailing v4 Prism tensors: {}",
            cur.remaining()
        ));
    }

    let (neighbors, neighbor_inv_sqrt) = build_neighbor_tables(34);
    Ok(V4PrismWeights {
        shape,
        networks,
        neighbors,
        neighbor_inv_sqrt,
    })
}

fn run_board_mix(
    bm: &BoardMixWeights,
    tokens: &mut [f32],
    first_tile: usize,
    tiles: usize,
    facts: Option<&[f32]>,
    neighbors: &[Vec<usize>],
) {
    let hidden = V4_HIDDEN;
    let down_w = V4_BOARD_CHANNELS - bm.facts;
    let mut norm_buf = [0.0f32; V4_HIDDEN];
    let mut u_all = vec![0.0f32; tiles * V4_BOARD_CHANNELS];

    for t in 0..tiles {
        let tok_idx = first_tile + t;
        rms_norm(
            &tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
            &bm.norm,
            V4_EPSILON,
            &mut norm_buf,
        );
        let dst = &mut u_all[t * V4_BOARD_CHANNELS..(t + 1) * V4_BOARD_CHANNELS];
        if let Some(f) = facts {
            let f_off = t * bm.facts;
            dst[..bm.facts].copy_from_slice(&f[f_off..f_off + bm.facts]);
            linear_vec(&norm_buf, &bm.down, None, &mut dst[bm.facts..]);
        } else {
            linear_vec(&norm_buf, &bm.down, None, &mut dst[..down_w]);
        }
    }

    let mut gathered = vec![0.0f32; V4_NEIGHBOR_COUNT * V4_BOARD_CHANNELS];
    let mut mixed = [0.0f32; V4_BOARD_CHANNELS];
    let mut delta = [0.0f32; V4_HIDDEN];

    for t in 0..tiles {
        gathered.fill(0.0);
        for g in 0..V4_NEIGHBOR_COUNT {
            let dst = &mut gathered[g * V4_BOARD_CHANNELS..(g + 1) * V4_BOARD_CHANNELS];
            for &o in &neighbors[t * V4_NEIGHBOR_COUNT + g] {
                let src = &u_all[o * V4_BOARD_CHANNELS..(o + 1) * V4_BOARD_CHANNELS];
                for c in 0..V4_BOARD_CHANNELS {
                    dst[c] += src[c];
                }
            }
        }
        linear_vec(&gathered, &bm.mix, None, &mut mixed);
        for v in &mut mixed {
            if *v < 0.0 {
                *v = 0.0;
            }
        }
        linear_vec(&mixed, &bm.up, None, &mut delta);
        let tok_idx = first_tile + t;
        let dst = &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden];
        for d in 0..hidden {
            dst[d] += delta[d];
        }
    }
}

fn forward_v4_member(
    net: &V4SingleNetwork,
    layout: &FormatLayout,
    inp: &SingleRowInputs,
    neighbors: &[Vec<usize>],
    neighbor_inv_sqrt: &[f32],
    out_action_scores: &mut [f32],
) {
    let hidden = V4_HIDDEN;
    let heads = V4_HEADS;
    let attn = V4_ATTENTION;
    let fixed = layout.fixed_tokens; // 39
    let seats = layout.seats; // 4
    let others = seats - 1; // 3
    let tiles = layout.tiles; // 34
    let first_opp = 2usize; // round(0), self(1), opp0(2)..opp2(4)
    let first_tile = 1 + seats; // 5
    let num_tokens = fixed + inp.events;
    let now_event = inp.relation[layout.rel_col_event] as i32;

    // 1. TokenEmbedding
    let mut tokens = vec![0.0f32; num_tokens * hidden];
    let mut pack_buf = Vec::with_capacity(300);

    pack_token(
        &inp.round_cat,
        &inp.round_scalar,
        &[],
        &layout.round,
        &net.emb_g.table,
        net.emb_g.dim,
        &mut pack_buf,
    );
    linear_vec(
        &pack_buf,
        &net.emb_g.project,
        Some(&net.emb_g.project_bias),
        &mut tokens[0..hidden],
    );

    let seat_cat_w = layout.seat.width;
    let seat_sc_w = inp.seat_scalar.len() / seats;
    for s in 0..seats {
        pack_token(
            &inp.seat_cat[s * seat_cat_w..(s + 1) * seat_cat_w],
            &inp.seat_scalar[s * seat_sc_w..(s + 1) * seat_sc_w],
            &[],
            &layout.seat,
            &net.emb_p.table,
            net.emb_p.dim,
            &mut pack_buf,
        );
        let tok_idx = 1 + s;
        linear_vec(
            &pack_buf,
            &net.emb_p.project,
            Some(&net.emb_p.project_bias),
            &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
        );
    }

    let tile_cat_w = layout.tile.width;
    for t in 0..tiles {
        pack_token(
            &inp.tile_cat[t * tile_cat_w..(t + 1) * tile_cat_w],
            &[],
            &[],
            &layout.tile,
            &net.emb_t.table,
            net.emb_t.dim,
            &mut pack_buf,
        );
        let tok_idx = first_tile + t;
        linear_vec(
            &pack_buf,
            &net.emb_t.project,
            Some(&net.emb_t.project_bias),
            &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
        );
    }

    let ev_cat_w = layout.event.width;
    let ev_sc_w = if inp.events > 0 {
        inp.event_scalar.len() / inp.events
    } else {
        1
    };
    for e in 0..inp.events {
        pack_token(
            &inp.event_cat[e * ev_cat_w..(e + 1) * ev_cat_w],
            &inp.event_scalar[e * ev_sc_w..(e + 1) * ev_sc_w],
            &[],
            &layout.event,
            &net.emb_e.table,
            net.emb_e.dim,
            &mut pack_buf,
        );
        let tok_idx = fixed + e;
        linear_vec(
            &pack_buf,
            &net.emb_e.project,
            Some(&net.emb_e.project_bias),
            &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
        );
    }

    // 2. RiverReader: read(cells) + add(tokens, cells)
    let rw = layout.rel_width;
    let col_w = V4_RIVER_EVENT + V4_RIVER_TILE; // 38
    let mut columns = vec![0.0f32; others * tiles * col_w];

    // Map physical tile id (1..34) -> tile token index (0..33) via relation[TILE]
    let mut tile_tok_by_rel_id = [255usize; 35];
    for t in 0..tiles {
        let tid = inp.relation[(first_tile + t) * rw + layout.rel_col_tile] as usize;
        if tid > 0 && tid <= 34 {
            tile_tok_by_rel_id[tid] = t;
        }
    }

    let mut norm_buf = [0.0f32; V4_HIDDEN];
    let mut ev_u = [0.0f32; V4_RIVER_EVENT];
    for e in 0..inp.events {
        let rel_row = &inp.relation[(fixed + e) * rw..(fixed + e + 1) * rw];
        let owner = rel_row[layout.rel_col_owner] as usize;
        let tid = rel_row[layout.rel_col_tile] as usize;
        if owner < 2 || owner > seats || tid == 0 || tid > 34 {
            continue;
        }
        let k = owner - 2; // opponent 0..2
        let t = tile_tok_by_rel_id[tid];
        if t >= tiles {
            continue;
        }
        rms_norm(
            &tokens[(fixed + e) * hidden..(fixed + e + 1) * hidden],
            &net.river.event_norm,
            V4_EPSILON,
            &mut norm_buf,
        );
        linear_vec(&norm_buf, &net.river.entry, Some(&net.river.entry_bias), &mut ev_u);
        let dst = &mut columns[(k * tiles + t) * col_w..(k * tiles + t) * col_w + V4_RIVER_EVENT];
        for c in 0..V4_RIVER_EVENT {
            dst[c] += silu(ev_u[c]);
        }
    }

    let mut tile_shared = [0.0f32; V4_RIVER_TILE];
    for t in 0..tiles {
        rms_norm(
            &tokens[(first_tile + t) * hidden..(first_tile + t + 1) * hidden],
            &net.river.tile_norm,
            V4_EPSILON,
            &mut norm_buf,
        );
        linear_vec(&norm_buf, &net.river.shared, None, &mut tile_shared);
        for k in 0..others {
            let dst =
                &mut columns[(k * tiles + t) * col_w + V4_RIVER_EVENT..(k * tiles + t + 1) * col_w];
            dst.copy_from_slice(&tile_shared);
        }
    }

    let mut round_r = [0.0f32; V4_RIVER_CELL];
    rms_norm(&tokens[0..hidden], &net.river.round_norm, V4_EPSILON, &mut norm_buf);
    linear_vec(&norm_buf, &net.river.round, None, &mut round_r);

    let mut seat_r = [[0.0f32; V4_RIVER_CELL]; 3];
    for k in 0..others {
        let tok_idx = first_opp + k;
        rms_norm(
            &tokens[tok_idx * hidden..(tok_idx + 1) * hidden],
            &net.river.seat_norm,
            V4_EPSILON,
            &mut norm_buf,
        );
        linear_vec(&norm_buf, &net.river.seat, None, &mut seat_r[k]);
    }

    let mut cells = vec![0.0f32; others * tiles * V4_RIVER_CELL];
    let mut avg_buf = vec![0.0f32; V4_NEIGHBOR_COUNT * col_w];
    let mut cell_tmp = [0.0f32; V4_RIVER_CELL];
    for k in 0..others {
        for t in 0..tiles {
            avg_buf.fill(0.0);
            for g in 0..V4_NEIGHBOR_COUNT {
                let ng_idx = t * V4_NEIGHBOR_COUNT + g;
                let scale = neighbor_inv_sqrt[ng_idx];
                let dst = &mut avg_buf[g * col_w..(g + 1) * col_w];
                for &o in &neighbors[ng_idx] {
                    let src = &columns[(k * tiles + o) * col_w..(k * tiles + o + 1) * col_w];
                    for c in 0..col_w {
                        dst[c] += src[c];
                    }
                }
                for v in dst.iter_mut() {
                    *v *= scale;
                }
            }
            linear_vec(&avg_buf, &net.river.near, Some(&net.river.near_bias), &mut cell_tmp);
            let dst =
                &mut cells[(k * tiles + t) * V4_RIVER_CELL..(k * tiles + t + 1) * V4_RIVER_CELL];
            for c in 0..V4_RIVER_CELL {
                dst[c] = silu(cell_tmp[c] + seat_r[k][c] + round_r[c]);
            }
        }
    }

    // RiverReader.add: update opponent seats & tiles
    let inv_sqrt_tiles = 1.0 / (tiles as f32).sqrt();
    let mut seat_sum = [0.0f32; V4_RIVER_CELL];
    let mut delta_h = [0.0f32; V4_HIDDEN];
    for k in 0..others {
        seat_sum.fill(0.0);
        for t in 0..tiles {
            let src =
                &cells[(k * tiles + t) * V4_RIVER_CELL..(k * tiles + t + 1) * V4_RIVER_CELL];
            for c in 0..V4_RIVER_CELL {
                seat_sum[c] += src[c];
            }
        }
        for v in &mut seat_sum {
            *v *= inv_sqrt_tiles;
        }
        linear_vec(&seat_sum, &net.river.seat_output, None, &mut delta_h);
        let tok_idx = first_opp + k;
        let dst = &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden];
        for d in 0..hidden {
            dst[d] += delta_h[d];
        }
    }

    let mut joined_tile = [0.0f32; 3 * V4_RIVER_CELL];
    for t in 0..tiles {
        for k in 0..others {
            let src =
                &cells[(k * tiles + t) * V4_RIVER_CELL..(k * tiles + t + 1) * V4_RIVER_CELL];
            joined_tile[k * V4_RIVER_CELL..(k + 1) * V4_RIVER_CELL].copy_from_slice(src);
        }
        linear_vec(&joined_tile, &net.river.tile_output, None, &mut delta_h);
        let tok_idx = first_tile + t;
        let dst = &mut tokens[tok_idx * hidden..(tok_idx + 1) * hidden];
        for d in 0..hidden {
            dst[d] += delta_h[d];
        }
    }

    // 3. Entry BoardMix x 2 (with BoardFacts)
    for b in 0..V4_ENTRY_BOARDS {
        run_board_mix(
            &net.boards[b],
            &mut tokens,
            first_tile,
            tiles,
            Some(&inp.v4_board_facts),
            neighbors,
        );
    }

    // 4. (EncoderLayer(fixedTokens) -> BoardMix(null)) x depth
    for (layer_idx, enc) in net.encoders.iter().enumerate() {
        let updated_fixed = run_encoder_layer(
            enc,
            layout,
            &tokens,
            &inp.relation,
            num_tokens,
            fixed,
            hidden,
            heads,
            V4_EPSILON,
            now_event,
        );
        tokens[..fixed * hidden].copy_from_slice(&updated_fixed);
        run_board_mix(
            &net.boards[V4_ENTRY_BOARDS + layer_idx],
            &mut tokens,
            first_tile,
            tiles,
            None,
            neighbors,
        );
    }

    // 5. Final RMSNorm on fixed tokens -> states [39, 256]
    let mut states = vec![0.0f32; fixed * hidden];
    for i in 0..fixed {
        rms_norm(
            &tokens[i * hidden..(i + 1) * hidden],
            &net.final_norm,
            V4_EPSILON,
            &mut states[i * hidden..(i + 1) * hidden],
        );
    }

    // 6. RiverCost + CandidateLayer (with CandidateSegments)
    let tr_n = inp.transitions;
    let rc_w = net.river_cost.width;
    let mut rc_seats = vec![0.0f32; others * rc_w];
    for k in 0..others {
        let tok_idx = first_opp + k;
        linear_vec(
            &states[tok_idx * hidden..(tok_idx + 1) * hidden],
            &net.river_cost.seat,
            Some(&net.river_cost.seat_bias),
            &mut rc_seats[k * rc_w..(k + 1) * rc_w],
        );
    }

    let cand = &net.candidate;
    let kv_w_k = &cand.kv[0..attn * hidden];
    let kv_b_k = &cand.kv_bias[0..attn];
    let kv_w_v = &cand.kv[attn * hidden..2 * attn * hidden];
    let kv_b_v = &cand.kv_bias[attn..2 * attn];

    let mut base_k = vec![0.0f32; fixed * attn];
    let mut base_v = vec![0.0f32; fixed * attn];
    for j in 0..fixed {
        let sj = &states[j * hidden..(j + 1) * hidden];
        linear_vec(sj, kv_w_k, Some(kv_b_k), &mut base_k[j * attn..(j + 1) * attn]);
        linear_vec(sj, kv_w_v, Some(kv_b_v), &mut base_v[j * attn..(j + 1) * attn]);
    }

    let rr = &net.reread;
    let rr_w_k = &rr.kv[0..attn * hidden];
    let rr_b_k = &rr.kv_bias[0..attn];
    let rr_w_v = &rr.kv[attn * hidden..2 * attn * hidden];
    let rr_b_v = &rr.kv_bias[attn..2 * attn];
    let mut rr_k = vec![0.0f32; fixed * attn];
    let mut rr_v = vec![0.0f32; fixed * attn];
    for j in 0..fixed {
        let sj = &states[j * hidden..(j + 1) * hidden];
        linear_vec(sj, rr_w_k, Some(rr_b_k), &mut rr_k[j * attn..(j + 1) * attn]);
        linear_vec(sj, rr_w_v, Some(rr_b_v), &mut rr_v[j * attn..(j + 1) * attn]);
    }

    // StateProduct precomputation on states
    let sp = &net.product;
    let sp_w = sp.width;
    let mut sp_common = vec![0.0f32; sp_w];
    linear_vec(&states[0..2 * hidden], &sp.state, None, &mut sp_common);
    let mut sp_shift = vec![0.0f32; others * sp_w];
    let mut sp_gain = vec![0.0f32; others * sp_w];
    let mut sp_seat_tmp = vec![0.0f32; 2 * sp_w];
    for k in 0..others {
        let tok_idx = first_opp + k;
        linear_vec(
            &states[tok_idx * hidden..(tok_idx + 1) * hidden],
            &sp.seat,
            None,
            &mut sp_seat_tmp,
        );
        sp_shift[k * sp_w..(k + 1) * sp_w].copy_from_slice(&sp_seat_tmp[0..sp_w]);
        for d in 0..sp_w {
            sp_gain[k * sp_w + d] = sp_seat_tmp[sp_w + d] + sp_common[d];
        }
    }
    let inv_sqrt_others = 1.0 / (others as f32).sqrt();

    let tr_cat_w = layout.transition.width;
    let tr_sc_w = if tr_n > 0 {
        inp.trans_scalar.len() / tr_n
    } else {
        6
    };
    let seg_stride = 6 * tiles; // 6 slots * 34 tiles per transition

    let mut q_buf = [0.0f32; V4_ATTENTION];
    let mut attn_buf = [0.0f32; V4_ATTENTION];
    let mut logits = vec![0.0f32; heads * fixed];
    let mut seg_k_off = vec![0.0f32; tiles * attn];
    let mut seg_v_off = vec![0.0f32; tiles * attn];
    let mut rc_danger = vec![0.0f32; rc_w];
    let mut rc_sum = vec![0.0f32; rc_w];
    let mut rc_out = [0.0f32; V4_HIDDEN];
    let mut tile_e = [0.0f32; V4_HIDDEN];
    let mut z = [0.0f32; V4_HIDDEN];
    let mut up_buf = vec![0.0f32; cand.ffn.width];
    let mut sp_parts = vec![0.0f32; 2 * sp_w];
    let mut sp_mixed = vec![0.0f32; sp_w];
    let mut tv_x = [0.0f32; V4_HIDDEN];
    let mut tv_y = [0.0f32; V4_TV_WIDTH];
    let mut tv_h = [0.0f32; V4_TV_WIDTH];
    let mut tv_o = [0.0f32; V4_TV_WIDTH];

    let mut tr_values = vec![0.0f32; tr_n];

    for tr in 0..tr_n {
        let tc = &inp.trans_cat[tr * tr_cat_w..(tr + 1) * tr_cat_w];
        let ts = &inp.trans_scalar[tr * tr_sc_w..(tr + 1) * tr_sc_w];
        let dex = &inp.discard_exact[tr * 8..(tr + 1) * 8];
        let codes = &inp.trans_code[tr * fixed..(tr + 1) * fixed];

        // CandidateLayer input projection
        pack_token(
            tc,
            ts,
            dex,
            &layout.transition,
            &cand.table,
            8,
            &mut pack_buf,
        );
        linear_vec(&pack_buf, &cand.project, Some(&cand.project_bias), &mut z);

        let act_id = tc[0];
        let call_disc = tc[layout.trans_col_call_discard];
        let main_tile = tc[layout.trans_col_main_tile];
        let discarded_tok = if call_disc > 0 {
            call_disc as usize
        } else if act_id == 1 || act_id == 7 {
            // 4P: DAHAI=1, RIICHI_DAHAI=7
            main_tile as usize
        } else {
            0
        };

        if discarded_tok > 0 && discarded_tok <= tiles {
            let t_idx = first_tile + (discarded_tok - 1);
            linear_vec(
                &states[t_idx * hidden..(t_idx + 1) * hidden],
                &cand.tile_entry,
                None,
                &mut tile_e,
            );
            for d in 0..hidden {
                z[d] += tile_e[d];
            }
        }

        // Precompute CandidateSegments KV offsets for tiles 0..34
        let segs = &inp.v4_seg_codes[tr * seg_stride..(tr + 1) * seg_stride];
        for t in 0..tiles {
            let s0 = segs[t] as usize; // ukeireRiver
            let s1 = segs[tiles + t] as usize; // ukeireDora
            let s2 = segs[2 * tiles + t] as usize; // seat 0
            let s3 = segs[3 * tiles + t] as usize; // seat 1
            let s4 = segs[4 * tiles + t] as usize; // seat 2
            let s5 = segs[5 * tiles + t] as usize; // seat 3
            let r0 = &net.segments.ukeire_river[s0 * 2 * attn..(s0 + 1) * 2 * attn];
            let r1 = &net.segments.ukeire_dora[s1 * 2 * attn..(s1 + 1) * 2 * attn];
            let r2 = &net.segments.seat_tables[0][s2 * 2 * attn..(s2 + 1) * 2 * attn];
            let r3 = &net.segments.seat_tables[1][s3 * 2 * attn..(s3 + 1) * 2 * attn];
            let r4 = &net.segments.seat_tables[2][s4 * 2 * attn..(s4 + 1) * 2 * attn];
            let r5 = &net.segments.seat_tables[3][s5 * 2 * attn..(s5 + 1) * 2 * attn];
            let dk = &mut seg_k_off[t * attn..(t + 1) * attn];
            let dv = &mut seg_v_off[t * attn..(t + 1) * attn];
            for d in 0..attn {
                dk[d] = r0[d] + r1[d] + r2[d] + r3[d] + r4[d] + r5[d];
                dv[d] = r0[attn + d]
                    + r1[attn + d]
                    + r2[attn + d]
                    + r3[attn + d]
                    + r4[attn + d]
                    + r5[attn + d];
            }
        }

        // CandidateLayer Attention
        rms_norm(&z, &cand.query_norm, V4_EPSILON, &mut norm_buf);
        linear_vec(&norm_buf, &cand.query, Some(&cand.query_bias), &mut q_buf);
        for j in 0..fixed {
            let cid = codes[j] as usize;
            let bk = &base_k[j * attn..(j + 1) * attn];
            let ck = &cand.code_key[cid * attn..(cid + 1) * attn];
            if j >= first_tile {
                let sk = &seg_k_off[(j - first_tile) * attn..(j - first_tile + 1) * attn];
                for h in 0..heads {
                    let ho = h * HEAD_WIDTH;
                    let mut dot = 0.0f32;
                    for d in 0..HEAD_WIDTH {
                        dot += q_buf[ho + d] * (bk[ho + d] + ck[ho + d] + sk[ho + d]);
                    }
                    logits[h * fixed + j] = dot * ATTN_SCALE;
                }
            } else {
                for h in 0..heads {
                    let ho = h * HEAD_WIDTH;
                    let mut dot = 0.0f32;
                    for d in 0..HEAD_WIDTH {
                        dot += q_buf[ho + d] * (bk[ho + d] + ck[ho + d]);
                    }
                    logits[h * fixed + j] = dot * ATTN_SCALE;
                }
            }
        }
        attn_buf.fill(0.0);
        for h in 0..heads {
            let row_l = &mut logits[h * fixed..(h + 1) * fixed];
            let mut max_l = f32::NEG_INFINITY;
            for &v in row_l.iter() {
                if v > max_l {
                    max_l = v;
                }
            }
            let mut sum = 0.0f32;
            for v in row_l.iter_mut() {
                *v = (*v - max_l).exp();
                sum += *v;
            }
            let inv = 1.0 / sum;
            let ho = h * HEAD_WIDTH;
            for j in 0..fixed {
                let wt = row_l[j] * inv;
                let cid = codes[j] as usize;
                let bv = &base_v[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                let cv = &cand.code_value[cid * attn + ho..cid * attn + ho + HEAD_WIDTH];
                if j >= first_tile {
                    let sv = &seg_v_off[(j - first_tile) * attn + ho
                        ..(j - first_tile) * attn + ho + HEAD_WIDTH];
                    for d in 0..HEAD_WIDTH {
                        attn_buf[ho + d] += wt * (bv[d] + cv[d] + sv[d]);
                    }
                } else {
                    for d in 0..HEAD_WIDTH {
                        attn_buf[ho + d] += wt * (bv[d] + cv[d]);
                    }
                }
            }
        }
        linear_vec(&attn_buf, &cand.output, Some(&cand.output_bias), &mut delta_h);
        for d in 0..hidden {
            z[d] += delta_h[d];
        }

        // Add RiverCost before CandidateLayer FFN
        if discarded_tok > 0 && discarded_tok <= tiles {
            let t_disc = discarded_tok - 1;
            rc_sum.fill(0.0);
            for k in 0..others {
                let c_slice = &cells[(k * tiles + t_disc) * V4_RIVER_CELL
                    ..(k * tiles + t_disc + 1) * V4_RIVER_CELL];
                linear_vec(
                    c_slice,
                    &net.river_cost.board,
                    Some(&net.river_cost.board_bias),
                    &mut rc_danger,
                );
                let rs = &rc_seats[k * rc_w..(k + 1) * rc_w];
                for d in 0..rc_w {
                    rc_sum[d] += silu(rc_danger[d]) * rs[d];
                }
            }
            linear_vec(&rc_sum, &net.river_cost.output, None, &mut rc_out);
            for d in 0..hidden {
                z[d] += rc_out[d];
            }
        }

        // CandidateLayer FFN
        rms_norm(&z, &cand.ffn.norm, V4_EPSILON, &mut norm_buf);
        linear_vec(&norm_buf, &cand.ffn.up, Some(&cand.ffn.up_bias), &mut up_buf);
        for v in &mut up_buf {
            *v = silu(*v);
        }
        linear_vec(&up_buf, &cand.ffn.down, Some(&cand.ffn.down_bias), &mut delta_h);
        for d in 0..hidden {
            z[d] += delta_h[d];
        }

        // 7. CandidateReread (states only, no CandidateSegments)
        rms_norm(&z, &rr.query_norm, V4_EPSILON, &mut norm_buf);
        linear_vec(&norm_buf, &rr.query, Some(&rr.query_bias), &mut q_buf);
        for j in 0..fixed {
            let cid = codes[j] as usize;
            let bk = &rr_k[j * attn..(j + 1) * attn];
            let ck = &rr.code_key[cid * attn..(cid + 1) * attn];
            for h in 0..heads {
                let ho = h * HEAD_WIDTH;
                let mut dot = 0.0f32;
                for d in 0..HEAD_WIDTH {
                    dot += q_buf[ho + d] * (bk[ho + d] + ck[ho + d]);
                }
                logits[h * fixed + j] = dot * ATTN_SCALE;
            }
        }
        attn_buf.fill(0.0);
        for h in 0..heads {
            let row_l = &mut logits[h * fixed..(h + 1) * fixed];
            let mut max_l = f32::NEG_INFINITY;
            for &v in row_l.iter() {
                if v > max_l {
                    max_l = v;
                }
            }
            let mut sum = 0.0f32;
            for v in row_l.iter_mut() {
                *v = (*v - max_l).exp();
                sum += *v;
            }
            let inv = 1.0 / sum;
            let ho = h * HEAD_WIDTH;
            for j in 0..fixed {
                let wt = row_l[j] * inv;
                let cid = codes[j] as usize;
                let bv = &rr_v[j * attn + ho..j * attn + ho + HEAD_WIDTH];
                let cv = &rr.code_value[cid * attn + ho..cid * attn + ho + HEAD_WIDTH];
                for d in 0..HEAD_WIDTH {
                    attn_buf[ho + d] += wt * (bv[d] + cv[d]);
                }
            }
        }
        linear_vec(&attn_buf, &rr.output, Some(&rr.output_bias), &mut delta_h);
        for d in 0..hidden {
            z[d] += delta_h[d];
        }

        // 8. StateProduct
        rms_norm(&z, &sp.norm, V4_EPSILON, &mut norm_buf);
        linear_vec(&norm_buf, &sp.up, Some(&sp.up_bias), &mut sp_parts);
        sp_mixed.fill(0.0);
        for k in 0..others {
            let sh = &sp_shift[k * sp_w..(k + 1) * sp_w];
            let gn = &sp_gain[k * sp_w..(k + 1) * sp_w];
            for d in 0..sp_w {
                sp_mixed[d] += silu(sp_parts[d] + sh[d]) * (sp_parts[sp_w + d] + gn[d]);
            }
        }
        for v in &mut sp_mixed {
            *v *= inv_sqrt_others;
        }
        linear_vec(&sp_mixed, &sp.down, None, &mut delta_h);
        for d in 0..hidden {
            z[d] += delta_h[d];
        }

        // 9. TransitionValue
        let mut sq = 0.0f32;
        for &val in &z {
            sq += val * val;
        }
        let inv_rms = 1.0 / (sq / (hidden as f32) + V4_EPSILON).sqrt();
        for d in 0..hidden {
            tv_x[d] = z[d] * inv_rms;
        }
        linear_vec(
            &tv_x,
            &net.value.projection,
            Some(&net.value.projection_bias),
            &mut tv_y,
        );
        for v in &mut tv_y {
            *v = v.tanh();
        }
        for blk in 0..2 {
            linear_vec(
                &tv_y,
                &net.value.inner[blk],
                Some(&net.value.inner_bias[blk]),
                &mut tv_h,
            );
            for v in &mut tv_h {
                *v = v.tanh();
            }
            linear_vec(
                &tv_h,
                &net.value.outer[blk],
                Some(&net.value.outer_bias[blk]),
                &mut tv_o,
            );
            for d in 0..V4_TV_WIDTH {
                tv_y[d] += V4_TV_RESIDUAL * tv_o[d];
            }
        }
        let mut v_score = 0.0f32;
        for d in 0..hidden {
            v_score += tv_x[d] * net.value.direct[d];
        }
        for d in 0..V4_TV_WIDTH {
            v_score += tv_y[d] * net.value.output[d];
        }
        tr_values[tr] = v_score;
    }

    // 10. Mix transition values per action (tau = 0.002)
    for (ai, meta) in inp.action_meta.iter().enumerate() {
        let s = meta.first_transition;
        let c = meta.transition_count;
        if c == 0 {
            continue;
        }
        if c == 1 {
            out_action_scores[ai] += tr_values[s];
        } else {
            let mut max_v = f32::NEG_INFINITY;
            for i in s..s + c {
                if tr_values[i] > max_v {
                    max_v = tr_values[i];
                }
            }
            let mut sum_w = 0.0f64;
            let mut sum_wv = 0.0f64;
            for i in s..s + c {
                let w = (((tr_values[i] - max_v) / V4_TEMPERATURE) as f64).exp();
                sum_w += w;
                sum_wv += w * (tr_values[i] as f64);
            }
            out_action_scores[ai] += if sum_w > 0.0 {
                (sum_wv / sum_w) as f32
            } else {
                max_v
            };
        }
    }
}

pub fn forward_v4_single_row(
    w: &V4PrismWeights,
    layout: &FormatLayout,
    inp: &SingleRowInputs,
) -> ForwardOutputs {
    let n_actions = inp.actions;
    let mut scores = vec![0.0f32; n_actions];
    for net in &w.networks {
        forward_v4_member(
            net,
            layout,
            inp,
            &w.neighbors,
            &w.neighbor_inv_sqrt,
            &mut scores,
        );
    }
    let inv_n = 1.0 / (w.networks.len().max(1) as f32);
    for s in &mut scores {
        *s *= inv_n;
    }
    ForwardOutputs {
        action_scores: scores,
        tenpai: Vec::new(),
        deal_in: [f32::NAN; 34],
        danger_points: [f32::NAN; 34],
    }
}
