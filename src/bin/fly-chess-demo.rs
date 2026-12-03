//! Persistent JSON-lines worker for Fly Chess (MaleCNS spiking neural network)
//! with online KC->MBON dopamine-modulated synaptic plasticity and atomic saving.
//!
//! Actions:
//! - "think":      run the spiking circuit on a FEN, choose a legal move from MBON readout,
//!                 and cache the move's KC eligibility traces for online learning.
//! - "dopamine":   inject artificial DAN spikes proportional to post-move reward, simulate
//!                 connected propagation, AND apply online KC->MBON synaptic plasticity using
//!                 the cached move trace (deduplicated by event_id / request_id).
//! - "game_end":   apply retroactive discounted eligibility update for a completed game
//!                 (win/loss/draw; aborted games do NOT trigger win/loss updates), clear game
//!                 traces, and atomically save the updated model to disk.
//! - "abort_game": discard in-progress game traces (e.g. mid-game rematch) without updating.
//! - "save":       atomically persist the current circuit to disk (with backup & verification).
//! - "compare":    run neutral (gain=1.0) vs current circuit on the same FEN.
//! - "reload":     load a different circuit checkpoint.
//! - "info":       connectome, model, and online-learning metadata.
use fly_chess_lab::{
    dopamine::Channel,
    encoding,
    lif::{self, Graph},
    moves,
    plasticity::{Circuit, LastGameSummary, OnlineLearningMeta, OnlineLearningParams},
};
use serde::Deserialize;
use serde_json::{Value, json};
use shakmaty::{CastlingMode, Chess, Color, Outcome, Position, Square, fen::Fen};
use std::{
    collections::{HashMap, HashSet},
    error::Error,
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize)]
struct Pools {
    input_pool: Vec<usize>,
}

#[derive(Deserialize)]
struct AtlasNode {
    index: usize,
    #[serde(default)]
    group: String,
}

#[derive(Deserialize)]
struct Atlas {
    nodes: Vec<AtlasNode>,
}

#[derive(Deserialize)]
struct Request {
    action: String,
    #[serde(default)]
    fen: String,
    #[serde(default)]
    last_move: Option<String>,
    #[serde(default = "default_seed")]
    seed: u64,
    #[serde(default)]
    model_path: Option<String>,
    #[serde(default)]
    request_id: Option<String>,
    /// Scalar reward in [0, 1] for the "dopamine" action.
    #[serde(default)]
    reward: Option<f64>,
    /// Game ID for online trace association and deduplication.
    #[serde(default)]
    game_id: Option<u64>,
    /// Move ply index (1-based after move is played) for deduplication.
    #[serde(default)]
    ply: Option<usize>,
    /// UCI move string for "dopamine" learning association.
    #[serde(default)]
    move_uci: Option<String>,
    /// Final game outcome from Fly Chess's perspective: "win" | "loss" | "draw" | "aborted".
    #[serde(default)]
    outcome: Option<String>,
    /// End reason string (e.g. "checkmate", "resign", "stalemate").
    #[serde(default)]
    reason: Option<String>,
    /// Optional target path for "save" action.
    #[serde(default)]
    save_path: Option<String>,
}

/// Peak artificial firing rate injected into each DAN at reward = 1.0.
const DA_MAX_RATE_HZ: f64 = 400.0;
/// Conservative online learning parameters (KC->MBON only, bounded [0.05, 3.0]).
const ONLINE_ETA_MOVE: f64 = 0.05;
const ONLINE_ETA_OUTCOME: f64 = 0.03;
const ONLINE_DISCOUNT_GAMMA: f64 = 0.92;
const ONLINE_MAX_STEP_DELTA: f64 = 0.05;
const CHECKPOINT_EVERY_MOVES: usize = 4;

fn default_seed() -> u64 {
    101
}

fn iso_now_utc() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // Compact RFC-3339-compatible UTC timestamp without external crate dependencies.
    let days = secs / 86400;
    let rem = secs % 86400;
    let h = rem / 3600;
    let m = (rem % 3600) / 60;
    let s = rem % 60;
    // Civil date from Unix epoch days (Howard Hinnant's algorithm)
    let z = days as i64 + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if mo <= 2 { y + 1 } else { y };
    format!("{yr:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

/// Compact per-move KC eligibility trace captured during `think` for subsequent online learning.
#[derive(Clone)]
struct MoveTrace {
    predicted_reward: f64,
    /// Centered action tag `code(action, k) - E[code(l, k)]` for each `(bin, mbon)` slot `k`.
    centered_tag: Vec<f64>,
    /// KC-indexed temporal eligibility `[bin * kc.len() + kc_slot]`.
    kc_late_trace: Vec<f64>,
    /// KC-indexed temporal preceding overlap `[bin * kc.len() + kc_slot]`.
    kc_early_trace: Vec<f64>,
    /// Per `(bin, mbon)` local competition denominators (sum of contacts * trace over KC afferents).
    local_late: Vec<f64>,
    local_early: Vec<f64>,
}

/// Context shared by every inference and online-learning request.
struct Ctx<'a> {
    graph: &'a Graph,
    pools: &'a Pools,
    atlas: &'a Atlas,
    dan: &'a [usize],
    /// DAN->MBON targeting channels derived directly from existing graph edges.
    channels: Vec<Channel>,
    dopamine_mass: Vec<f64>,
    /// Map from graph neuron index -> KC slot (None if neuron is not a KC).
    kc_slot: Vec<Option<usize>>,
    /// Indices into `circuit.edges` whose presynaptic neuron is a KC (strictly KC->MBON).
    kc_mbon_edge_indices: Vec<usize>,
    /// Optional persistent save path for atomic online model saving.
    save_path: Option<PathBuf>,
}

struct OnlineState {
    /// Latest trace per `(game_id, move_uci)` waiting for its post-move dopamine signal.
    pending_traces: HashMap<(u64, String), MoveTrace>,
    /// Traces of all confirmed Fly moves in the active game (for game-end retroactive update).
    game_traces: HashMap<u64, Vec<MoveTrace>>,
    /// Deduplication set of `event_id`s already applied to weights.
    applied_events: HashSet<String>,
    /// Deduplication set of `game_id`s whose game-end update has already been applied.
    completed_games: HashSet<u64>,
    /// Snapshot of gains at the start of each game_id to report exact per-game delta.
    game_start_gains: HashMap<u64, Vec<f32>>,
    /// Number of per-move updates since last checkpoint save.
    unsaved_updates: usize,
    /// Last atomic save status string.
    save_status: String,
    /// Whether the model was recovered from a backup on startup.
    recovered_from_backup: bool,
}

impl OnlineState {
    fn new(recovered_from_backup: bool) -> Self {
        Self {
            pending_traces: HashMap::new(),
            game_traces: HashMap::new(),
            applied_events: HashSet::new(),
            completed_games: HashSet::new(),
            game_start_gains: HashMap::new(),
            unsaved_updates: 0,
            save_status: if recovered_from_backup {
                "バックアップから復旧済み".into()
            } else {
                "保存済み".into()
            },
            recovered_from_backup,
        }
    }
}

struct UpdateMetrics {
    synapses_changed: usize,
    mean_abs_delta: f64,
    max_abs_delta: f64,
}

fn build_dan_channels(graph: &Graph, dan: &[usize], mbon: &[usize]) -> (Vec<Channel>, Vec<f64>) {
    let mut mbon_slot = HashMap::with_capacity(mbon.len());
    for (i, &m) in mbon.iter().enumerate() {
        mbon_slot.insert(m, i);
    }
    let mut channels = Vec::new();
    let mut dopamine_mass = vec![0.0f64; mbon.len()];
    for &d in dan {
        let mut raw = Vec::new();
        for e in graph.offsets[d]..graph.offsets[d + 1] {
            let post = graph.targets[e] as usize;
            if let Some(&slot) = mbon_slot.get(&post) {
                let w = (graph.weights[e] as f64).abs();
                if w > 0.0 {
                    raw.push((slot, w));
                }
            }
        }
        if !raw.is_empty() {
            let total: f64 = raw.iter().map(|&(_, w)| w).sum();
            let targets: Vec<(usize, f64)> = raw.into_iter().map(|(s, w)| (s, w / total)).collect();
            for &(s, w) in &targets {
                dopamine_mass[s] += w;
            }
            channels.push(Channel { neuron: d, targets });
        }
    }
    // Fallback if a custom graph has no DAN->MBON edges: uniform per-MBON channel
    if channels.is_empty() && !mbon.is_empty() {
        for slot in 0..mbon.len() {
            channels.push(Channel {
                neuron: slot,
                targets: vec![(slot, 1.0)],
            });
            dopamine_mass[slot] = 1.0;
        }
    }
    (channels, dopamine_mass)
}

fn build_kc_mbon_indices(graph: &Graph, circuit: &Circuit) -> (Vec<Option<usize>>, Vec<usize>) {
    let mut kc_slot = vec![None; graph.ids.len()];
    for (slot, &node) in circuit.kc.iter().enumerate() {
        kc_slot[node] = Some(slot);
    }
    let kc_mbon_edge_indices: Vec<usize> = (0..circuit.edges.len())
        .filter(|&i| kc_slot[circuit.pres[i]].is_some())
        .collect();
    (kc_slot, kc_mbon_edge_indices)
}

fn ensure_online_meta(circuit: &mut Circuit, source_model: &str, source_sha256: &str) {
    if circuit.online_learning.is_none() {
        circuit.online_learning = Some(OnlineLearningMeta {
            online_version: "fly-chess-online-v1".into(),
            source_model: source_model.into(),
            source_sha256: source_sha256.into(),
            games_completed: 0,
            fly_moves_total: 0,
            online_updates: 0,
            last_saved_at: iso_now_utc(),
            params: OnlineLearningParams {
                eta_move: ONLINE_ETA_MOVE,
                eta_outcome: ONLINE_ETA_OUTCOME,
                discount_gamma: ONLINE_DISCOUNT_GAMMA,
                max_step_delta: ONLINE_MAX_STEP_DELTA,
                target: "KC->MBON".into(),
            },
            last_game: None,
        });
    }
}

/// Apply one local dopamine-gated KC->MBON synaptic weight update with strict bounds,
/// finite-value checks, and automatic rollback on any anomaly.
fn apply_kc_mbon_update(
    ctx: &Ctx,
    circuit: &mut Circuit,
    dense: &mut [f32],
    trace: &MoveTrace,
    advantage: f64,
    eta: f64,
) -> Result<UpdateMetrics, String> {
    if !advantage.is_finite() || !eta.is_finite() || eta <= 0.0 {
        return Err("Non-finite advantage or eta".into());
    }
    let bins = circuit.time_bins;
    let mbon_len = circuit.mbon.len();
    let kc_len = circuit.kc.len();

    // 1) Compute preference per (bin, mbon) = centered_action_tag * advantage
    let preference: Vec<f64> = trace.centered_tag.iter().map(|&tag| tag * advantage).collect();

    // 2) Project preference through anatomical DAN->MBON channels into nonnegative early/late pulses
    let mut da = vec![0.0f64; bins * mbon_len];
    let mut early_da = vec![0.0f64; bins * mbon_len];
    for bin in 0..bins {
        let offset = bin * mbon_len;
        for channel in &ctx.channels {
            let pref: f64 = channel
                .targets
                .iter()
                .map(|&(m, w)| preference[offset + m] * w)
                .sum();
            let late_pulse = pref.max(0.0);
            let early_pulse = (-pref).max(0.0);
            for &(m, w) in &channel.targets {
                da[offset + m] += late_pulse * w;
                early_da[offset + m] += early_pulse * w;
            }
        }
    }

    // 3) Backup gains for atomic rollback if any anomaly occurs
    let rollback = circuit.gains.clone();
    let mut synapses_changed = 0usize;
    let mut sum_abs_delta = 0.0f64;
    let mut max_abs_delta = 0.0f64;

    // 4) Update ONLY KC->MBON plastic synapses using local eligibility traces + local competition
    for &i in &ctx.kc_mbon_edge_indices {
        let Some(k_slot) = ctx.kc_slot[circuit.pres[i]] else {
            continue;
        };
        let contacts = ctx.graph.weights[circuit.edges[i]] as f64;
        let m_slot = circuit.groups[i];
        let denom = ctx.dopamine_mass[m_slot].max(1.0);
        let mut delta = 0.0f64;

        for bin in 0..bins {
            let group = bin * mbon_len + m_slot;
            let mut late_t = trace.kc_late_trace[bin * kc_len + k_slot];
            let mut early_t = trace.kc_early_trace[bin * kc_len + k_slot];

            // Local MBON competition (exact Fly Shogi config/dopamine.json rule)
            late_t = if trace.local_late[group] > 0.0 {
                late_t * contacts / trace.local_late[group]
            } else {
                0.0
            };
            early_t = if trace.local_early[group] > 0.0 {
                early_t * contacts / trace.local_early[group]
            } else {
                0.0
            };

            // Saturating trace
            late_t /= 1.0 + late_t;
            early_t /= 1.0 + early_t;

            delta += eta
                * (early_t * (early_da[group] / denom).min(1.0)
                    - late_t * (da[group] / denom).min(1.0));
        }

        if !delta.is_finite() {
            circuit.gains = rollback;
            return Err("Non-finite weight delta detected; rolled back".into());
        }
        let clamped_delta = delta.clamp(-ONLINE_MAX_STEP_DELTA, ONLINE_MAX_STEP_DELTA);
        let old_g = circuit.gains[i];
        let new_g = (old_g as f64 + clamped_delta).clamp(0.05, 3.0) as f32;
        if !new_g.is_finite() || !(0.05..=3.0).contains(&new_g) {
            circuit.gains = rollback;
            return Err("Invalid updated gain detected; rolled back".into());
        }
        let actual_delta = (new_g as f64 - old_g as f64).abs();
        if actual_delta > 0.0 {
            circuit.gains[i] = new_g;
            synapses_changed += 1;
            sum_abs_delta += actual_delta;
            if actual_delta > max_abs_delta {
                max_abs_delta = actual_delta;
            }
        }
    }

    // 5) Validate circuit integrity before committing to dense weights
    if let Err(err) = circuit.validate(ctx.graph) {
        circuit.gains = rollback;
        return Err(format!("Post-update validation failed ({err}); rolled back"));
    }
    for &i in &ctx.kc_mbon_edge_indices {
        dense[circuit.edges[i]] = circuit.gains[i];
    }

    let mean_abs_delta = if synapses_changed > 0 {
        sum_abs_delta / synapses_changed as f64
    } else {
        0.0
    };
    Ok(UpdateMetrics {
        synapses_changed,
        mean_abs_delta,
        max_abs_delta,
    })
}

/// Atomic Save with read-back JSON + Circuit validation and automatic backup of previous model.
fn atomic_save_circuit(graph: &Graph, circuit: &mut Circuit, target: &Path) -> Result<Value, String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create save dir: {e}"))?;
    }
    let saved_at = iso_now_utc();
    if let Some(meta) = circuit.online_learning.as_mut() {
        meta.last_saved_at = saved_at.clone();
    }
    circuit.validate(graph)?;

    let bytes = serde_json::to_vec(circuit).map_err(|e| format!("Serialize error: {e}"))?;
    let tmp = target.with_extension("json.tmp");
    let backup = target.with_extension("backup.json");

    // 1) Write temporary file and sync to disk
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("Create tmp failed: {e}"))?;
        f.write_all(&bytes)
            .map_err(|e| format!("Write tmp failed: {e}"))?;
        f.sync_all().map_err(|e| format!("Sync tmp failed: {e}"))?;
    }

    // 2) Read back and validate JSON + Circuit before replacing the live model
    let verify_bytes = fs::read(&tmp).map_err(|e| format!("Read-back tmp failed: {e}"))?;
    let verified: Circuit =
        serde_json::from_slice(&verify_bytes).map_err(|e| format!("JSON read-back invalid: {e}"))?;
    verified
        .validate(graph)
        .map_err(|e| format!("Circuit read-back invalid: {e}"))?;

    // 3) Back up the previous valid model before replacing
    if target.exists() {
        let _ = fs::copy(target, &backup);
    }

    // 4) Replace target file atomically (handle Windows rename-over-existing)
    if let Err(_e) = fs::rename(&tmp, target) {
        if target.exists() {
            fs::remove_file(target).map_err(|e| format!("Remove old target failed: {e}"))?;
        }
        fs::rename(&tmp, target).map_err(|e| format!("Rename tmp to target failed: {e}"))?;
    }

    Ok(json!({
        "saved": true,
        "path": target.to_string_lossy(),
        "backup_path": backup.to_string_lossy(),
        "bytes": bytes.len(),
        "saved_at": saved_at
    }))
}

fn parse_last_move(s: Option<&str>) -> Option<(Square, Square)> {
    let u = s?;
    if u.len() < 4 {
        return None;
    }
    let from = u[0..2].parse::<Square>().ok()?;
    let to = u[2..4].parse::<Square>().ok()?;
    Some((from, to))
}

fn terminal_reason(p: &Chess) -> Option<String> {
    if let Some(outcome) = p.outcome() {
        return Some(match outcome {
            Outcome::Decisive {
                winner: Color::White,
            } => "checkmate_white_wins".into(),
            Outcome::Decisive {
                winner: Color::Black,
            } => "checkmate_black_wins".into(),
            Outcome::Draw => {
                if p.legal_moves().is_empty() {
                    "stalemate".into()
                } else {
                    "insufficient_material".into()
                }
            }
        });
    }
    if p.halfmoves() >= 100 {
        return Some("fifty_move_rule".into());
    }
    None
}

fn gain_stats(circuit: &Circuit) -> Value {
    let n = circuit.gains.len().max(1) as f64;
    let mean = circuit.gains.iter().map(|&g| g as f64).sum::<f64>() / n;
    let min = circuit.gains.iter().copied().fold(f32::INFINITY, f32::min);
    let max = circuit.gains.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    json!({
        "mean": mean,
        "min": min,
        "max": max,
        "potentiated": circuit.gains.iter().filter(|&&g| g > 1.0).count(),
        "depressed": circuit.gains.iter().filter(|&&g| g < 1.0).count(),
        "unchanged": circuit.gains.iter().filter(|&&g| g == 1.0).count(),
    })
}

fn diff_gains(before: &[f32], after: &[f32]) -> UpdateMetrics {
    let mut changed = 0usize;
    let mut sum_abs = 0.0f64;
    let mut max_abs = 0.0f64;
    for (&a, &b) in before.iter().zip(after.iter()) {
        let d = (b as f64 - a as f64).abs();
        if d > 1e-9 {
            changed += 1;
            sum_abs += d;
            if d > max_abs {
                max_abs = d;
            }
        }
    }
    UpdateMetrics {
        synapses_changed: changed,
        mean_abs_delta: if changed > 0 {
            sum_abs / changed as f64
        } else {
            0.0
        },
        max_abs_delta: max_abs,
    }
}

fn bin_sums(counts: &[u32], n: usize, idx: &[usize]) -> Vec<u64> {
    counts
        .chunks(n)
        .map(|c| idx.iter().map(|&i| c[i] as u64).sum())
        .collect()
}

fn run_inference(
    p: &Chess,
    last_move: Option<(Square, Square)>,
    seed: u64,
    game_id: Option<u64>,
    ctx: &Ctx,
    circuit: &Circuit,
    gains: &[f32],
    online: Option<&mut OnlineState>,
) -> Result<Value, Box<dyn Error>> {
    let graph = ctx.graph;
    let began = Instant::now();
    let legal_moves = p.legal_moves();
    if legal_moves.is_empty() {
        return Ok(json!({ "move": null, "terminal": terminal_reason(p) }));
    }

    let active_features = if circuit.categorical_input {
        encoding::encode_categorical(p, last_move)
            .iter()
            .filter(|&&b| b != 0)
            .count()
    } else {
        encoding::encode(p).iter().filter(|&&b| b != 0).count()
    };

    let sim_began = Instant::now();
    let result = circuit.run(graph, &ctx.pools.input_pool, p, last_move, seed, gains)?;
    let simulation_wall_ms = sim_began.elapsed().as_secs_f64() * 1000.0;
    let counts = result.policy_counts();
    let scores = circuit.logits(graph, counts);

    let mut ranked: Vec<_> = legal_moves
        .iter()
        .map(|m| {
            let label = moves::move_to_label(m, p.turn()).expect("valid compact label");
            (label, moves::move_to_uci(m), scores[label])
        })
        .collect();
    ranked.sort_by(|a, b| b.2.total_cmp(&a.2).then(a.0.cmp(&b.0)));

    let spread = ranked[0].2 - ranked.last().unwrap().2;
    let is_neutral = ranked.len() > 1 && spread.abs() <= 1e-12;
    let decision_basis = if ranked.len() == 1 {
        "only_legal_move"
    } else if is_neutral {
        "tie_break_lowest_label"
    } else {
        "snn_argmax"
    };

    let max_logit = ranked[0].2 / 0.02;
    let exps: Vec<f64> = ranked.iter().map(|r| (r.2 / 0.02 - max_logit).exp()).collect();
    let total_exp: f64 = exps.iter().sum();
    let weights: Vec<f64> = exps
        .iter()
        .map(|&e| 0.9 * e / total_exp + 0.1 / ranked.len() as f64)
        .collect();
    let predicted_reward = weights[0];

    // Record compact MoveTrace for online KC->MBON learning when invoked during a game
    if let (Some(gid), Some(state)) = (game_id, online) {
        state
            .game_start_gains
            .entry(gid)
            .or_insert_with(|| circuit.gains.clone());
        let bins = circuit.time_bins;
        let mbon_len = circuit.mbon.len();
        let kc_len = circuit.kc.len();
        let n = graph.ids.len();
        let chosen_label = ranked[0].0;
        let chosen_uci = ranked[0].1.clone();

        let centered_tag: Vec<f64> = (0..bins * mbon_len)
            .map(|k| {
                let expected: f64 = ranked
                    .iter()
                    .zip(&weights)
                    .map(|(r, &w)| w * circuit.code(r.0, k))
                    .sum();
                circuit.code(chosen_label, k) - expected
            })
            .collect();

        let mut kc_late_trace = vec![0.0f64; bins * kc_len];
        let mut kc_early_trace = vec![0.0f64; bins * kc_len];
        for bin in 0..bins {
            for (slot, &kc_node) in circuit.kc.iter().enumerate() {
                kc_late_trace[bin * kc_len + slot] = result.temporal_eligibility[bin * n + kc_node];
                kc_early_trace[bin * kc_len + slot] =
                    result.temporal_preceding_overlap[bin * n + kc_node];
            }
        }
        let mut local_late = vec![0.0f64; bins * mbon_len];
        let mut local_early = vec![0.0f64; bins * mbon_len];
        for bin in 0..bins {
            for &i in &ctx.kc_mbon_edge_indices {
                let Some(k_slot) = ctx.kc_slot[circuit.pres[i]] else {
                    continue;
                };
                let k = bin * mbon_len + circuit.groups[i];
                let contacts = graph.weights[circuit.edges[i]] as f64;
                local_late[k] += contacts * kc_late_trace[bin * kc_len + k_slot];
                local_early[k] += contacts * kc_early_trace[bin * kc_len + k_slot];
            }
        }
        state.pending_traces.insert(
            (gid, chosen_uci),
            MoveTrace {
                predicted_reward,
                centered_tag,
                kc_late_trace,
                kc_early_trace,
                local_late,
                local_early,
            },
        );
    }

    let candidates: Vec<_> = ranked
        .iter()
        .take(8)
        .map(|r| {
            json!({
                "move": r.1,
                "label": r.0,
                "score": r.2,
                "prob": (r.2 / 0.02 - max_logit).exp() / total_exp
            })
        })
        .collect();

    let n = graph.ids.len();
    let time_bins = counts.len() / n;
    let mbon_drive = circuit.activity(graph, counts);
    let mean_abs_mbon_drive =
        mbon_drive.iter().map(|x| x.abs()).sum::<f64>() / mbon_drive.len().max(1) as f64;

    let brain_activity: Vec<Vec<u32>> = counts
        .chunks(n)
        .map(|c| ctx.atlas.nodes.iter().map(|node| c[node.index]).collect())
        .collect();
    let population: Vec<u64> = counts
        .chunks(n)
        .map(|c| c.iter().map(|&x| x as u64).sum())
        .collect();

    let kc_bin = bin_sums(counts, n, &circuit.kc);
    let mbon_bin = bin_sums(counts, n, &circuit.mbon);
    let dan_bin = bin_sums(counts, n, ctx.dan);
    let mbon_counts: Vec<u32> = circuit.mbon.iter().map(|&i| result.counts[i]).collect();

    let mut mbon_neurons: Vec<_> = circuit
        .mbon
        .iter()
        .map(|&i| (graph.ids[i], result.counts[i]))
        .collect();
    mbon_neurons.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));

    let telemetry = json!({
        "elapsed_ms": began.elapsed().as_secs_f64() * 1000.0,
        "simulation_wall_ms": simulation_wall_ms,
        "simulation_ms": circuit.steps as f64 * 0.1,
        "observation_start_ms": circuit.observation_start as f64 * 0.1,
        "bin_ms": (circuit.steps - circuit.observation_start) as f64 * 0.1 / time_bins.max(1) as f64,
        "time_bins": time_bins,
        "brain_activity": brain_activity,
        "population_activity": population,
        "kc_bin_spikes": kc_bin,
        "mbon_bin_spikes": mbon_bin,
        "dan_bin_spikes": dan_bin,
        "dan_neurons": ctx.dan.len(),
        "mbon_counts": mbon_counts,
        "mbon_drive": mbon_drive,
        "neurons": n,
        "edges": graph.targets.len(),
        "active_features": active_features,
        "spiking_neurons": result.counts.iter().filter(|&&c| c > 0).count(),
        "total_spikes": result.counts.iter().map(|&c| c as u64).sum::<u64>(),
        "kc_spikes": circuit.kc.iter().map(|&i| result.counts[i] as u64).sum::<u64>(),
        "kc_active": circuit.kc.iter().filter(|&&i| result.counts[i] > 0).count(),
        "output_spikes": circuit.mbon.iter().map(|&i| result.counts[i] as u64).sum::<u64>(),
        "output_active": circuit.mbon.iter().filter(|&&i| result.counts[i] > 0).count(),
        "mean_abs_mbon_drive": mean_abs_mbon_drive,
        "stimulus_events": result.stimulus_events,
        "is_neutral_tie": is_neutral,
        "decision_basis": decision_basis,
        "candidates": candidates,
        "top_neurons": mbon_neurons.iter().take(24).map(|&(id, c)| json!({"id": id.to_string(), "count": c})).collect::<Vec<_>>(),
        "gain_stats": gain_stats(circuit),
        "learning": circuit.info(),
        "online_learning": circuit.online_learning
    });

    Ok(json!({
        "move": ranked[0].1,
        "label": ranked[0].0,
        "predicted_reward": predicted_reward,
        "is_neutral_tie": is_neutral,
        "decision_basis": decision_basis,
        "legal_count": legal_moves.len(),
        "telemetry": telemetry
    }))
}

/// Deliver one dopamine signal: inject artificial spikes into DANs, simulate connected
/// propagation, AND (when a matching MoveTrace exists) apply online KC->MBON plasticity.
fn run_dopamine(
    req: &Request,
    ctx: &Ctx,
    circuit: &mut Circuit,
    dense: &mut [f32],
    online: &mut OnlineState,
) -> Result<Value, Box<dyn Error>> {
    let reward = req.reward.ok_or("Missing reward")?;
    if !reward.is_finite() || !(0.0..=1.0).contains(&reward) {
        return Err("reward must be within [0, 1]".into());
    }
    if ctx.dan.is_empty() {
        return Err("No DAN neurons in the atlas; cannot deliver dopamine".into());
    }
    let graph = ctx.graph;
    let n = graph.ids.len();
    let steps = circuit.steps;
    let bins = circuit.time_bins;
    let rate_hz = DA_MAX_RATE_HZ * reward;
    let p = rate_hz * 0.1 / 1000.0;
    let stim_seed = lif::mix(req.seed ^ 0xDA0D_A0DA);
    let bin_steps = steps / bins;
    let mut events = vec![Vec::new(); steps];
    let mut injected_bin = vec![0u64; bins];
    let mut injected_per_dan = vec![0u32; ctx.dan.len()];
    for (t, step) in events.iter_mut().enumerate() {
        for (slot, &d) in ctx.dan.iter().enumerate() {
            let draw = lif::mix(
                stim_seed
                    ^ (t as u64).wrapping_mul(0xd1342543de82ef95)
                    ^ (slot as u64).wrapping_mul(0x9e3779b97f4a7c15),
            );
            if ((draw >> 11) as f64) * (1.0 / 9007199254740992.0) < p {
                step.push(d);
                injected_bin[(t / bin_steps).min(bins - 1)] += 1;
                injected_per_dan[slot] += 1;
            }
        }
    }
    let cfg = lif::Simulation {
        steps,
        direct: ctx.dan.to_vec(),
        active: vec![true; ctx.dan.len()],
        rate_hz: 0.0,
        seed: stim_seed,
        outputs: circuit.mbon.clone(),
        disconnected: false,
        events: Some(events),
        trace: false,
    };
    let began = Instant::now();
    let result = lif::simulate_gains_window(graph, &cfg, Some(dense), bins, 0)?;
    let counts = result.policy_counts();

    let mut received = vec![0.0f64; n];
    for &d in ctx.dan {
        let c = result.counts[d] as f64;
        if c == 0.0 {
            continue;
        }
        for e in graph.offsets[d]..graph.offsets[d + 1] {
            received[graph.targets[e] as usize] += c * graph.weights[e] as f64 * dense[e] as f64;
        }
    }
    let is_dan = {
        let mut v = vec![false; n];
        for &d in ctx.dan {
            v[d] = true;
        }
        v
    };
    let receptor_bin: Vec<u64> = counts
        .chunks(n)
        .map(|c| (0..n).filter(|&i| !is_dan[i]).map(|i| c[i] as u64).sum())
        .collect();
    let brain_activity: Vec<Vec<u32>> = counts
        .chunks(n)
        .map(|c| ctx.atlas.nodes.iter().map(|node| c[node.index]).collect())
        .collect();
    let dan_spikes: u64 = ctx.dan.iter().map(|&d| result.counts[d] as u64).sum();
    let injected: u64 = injected_per_dan.iter().map(|&x| x as u64).sum();

    // Online KC->MBON synaptic plasticity (strictly deduplicated by event_id)
    let event_key = req
        .request_id
        .clone()
        .unwrap_or_else(|| format!("{}:{}:{}", req.game_id.unwrap_or(0), req.ply.unwrap_or(0), req.move_uci.as_deref().unwrap_or("")));
    let mut weight_update = json!({
        "applied": false,
        "skipped_duplicate": false,
        "synapses_changed": 0,
        "mean_abs_delta": 0.0,
        "max_abs_delta": 0.0,
        "rpe": 0.0,
        "checkpoint_saved": false
    });

    if online.applied_events.contains(&event_key) {
        weight_update["skipped_duplicate"] = json!(true);
    } else if let (Some(gid), Some(uci)) = (req.game_id, req.move_uci.as_deref()) {
        if let Some(trace) = online.pending_traces.remove(&(gid, uci.to_string())) {
            let rpe = reward - trace.predicted_reward;
            let metrics = apply_kc_mbon_update(ctx, circuit, dense, &trace, rpe, ONLINE_ETA_MOVE)?;
            online.applied_events.insert(event_key.clone());
            circuit.samples += 1;
            circuit.updates += 1;
            if let Some(meta) = circuit.online_learning.as_mut() {
                meta.fly_moves_total += 1;
                meta.online_updates += 1;
            }
            // Keep trace for game-end retroactive outcome learning
            let list = online.game_traces.entry(gid).or_default();
            if list.len() < 200 {
                list.push(trace);
            }
            online.unsaved_updates += 1;
            let mut checkpoint_saved = false;
            if online.unsaved_updates >= CHECKPOINT_EVERY_MOVES {
                if let Some(path) = &ctx.save_path {
                    if atomic_save_circuit(graph, circuit, path).is_ok() {
                        online.unsaved_updates = 0;
                        online.save_status = "保存済み（チェックポイント）".into();
                        checkpoint_saved = true;
                    }
                }
            } else {
                online.save_status = "対局中（未保存の更新あり）".into();
            }
            let game_diff = online
                .game_start_gains
                .get(&gid)
                .map(|start| diff_gains(start, &circuit.gains));
            weight_update = json!({
                "applied": true,
                "skipped_duplicate": false,
                "synapses_changed": metrics.synapses_changed,
                "mean_abs_delta": metrics.mean_abs_delta,
                "max_abs_delta": metrics.max_abs_delta,
                "rpe": rpe,
                "game_synapses_changed": game_diff.as_ref().map(|d| d.synapses_changed).unwrap_or(metrics.synapses_changed),
                "game_mean_abs_delta": game_diff.as_ref().map(|d| d.mean_abs_delta).unwrap_or(metrics.mean_abs_delta),
                "checkpoint_saved": checkpoint_saved,
                "save_status": online.save_status
            });
        }
    }

    Ok(json!({
        "dopamine": {
            "reward": reward,
            "max_rate_hz": DA_MAX_RATE_HZ,
            "rate_hz": rate_hz,
            "dan_neurons": ctx.dan.len(),
            "injected_events": injected,
            "injected_bin": injected_bin,
            "injected_per_dan": injected_per_dan,
            "dan_spikes": dan_spikes,
            "dan_bin_spikes": bin_sums(counts, n, ctx.dan),
            "mbon_bin_spikes": bin_sums(counts, n, &circuit.mbon),
            "receptor_bin_spikes": receptor_bin,
            "receptor_spikes": receptor_bin.iter().sum::<u64>(),
            "mbon_received": circuit.mbon.iter().map(|&m| received[m]).collect::<Vec<_>>(),
            "receptor_neurons_reached": received.iter().filter(|&&r| r != 0.0).count(),
            "receptor_neurons_spiking": (0..n).filter(|&i| !is_dan[i] && result.counts[i] > 0).count(),
            "received_total": received.iter().sum::<f64>(),
            "da_received_atlas": ctx.atlas.nodes.iter().map(|node| received[node.index]).collect::<Vec<_>>(),
            "brain_activity": brain_activity,
            "time_bins": bins,
            "bin_ms": steps as f64 * 0.1 / bins as f64,
            "simulation_ms": steps as f64 * 0.1,
            "simulation_wall_ms": began.elapsed().as_secs_f64() * 1000.0,
            "plasticity": "online KC->MBON dopamine eligibility update"
        },
        "weight_update": weight_update,
        "gain_stats": gain_stats(circuit),
        "online_learning": circuit.online_learning
    }))
}

fn run_game_end(
    req: &Request,
    ctx: &Ctx,
    circuit: &mut Circuit,
    dense: &mut [f32],
    online: &mut OnlineState,
) -> Result<Value, Box<dyn Error>> {
    let gid = req.game_id.ok_or("Missing game_id")?;
    let outcome = req.outcome.as_deref().ok_or("Missing outcome")?;
    let reason = req.reason.as_deref().unwrap_or("unknown");

    // Aborted games (mid-game rematch) NEVER trigger win/loss learning; clean up traces only.
    if outcome == "aborted" {
        online.pending_traces.retain(|&(g, _), _| g != gid);
        online.game_traces.remove(&gid);
        online.game_start_gains.remove(&gid);
        return Ok(json!({
            "game_id": gid,
            "outcome": "aborted",
            "applied": false,
            "saved": false,
            "save_status": online.save_status,
            "online_learning": circuit.online_learning
        }));
    }

    if online.completed_games.contains(&gid) {
        return Ok(json!({
            "game_id": gid,
            "outcome": outcome,
            "applied": false,
            "skipped_duplicate": true,
            "saved": true,
            "save_status": online.save_status,
            "online_learning": circuit.online_learning
        }));
    }

    let r_end: f64 = match outcome {
        "win" => 1.0,
        "loss" => -1.0,
        "draw" => 0.0,
        other => return Err(format!("Invalid outcome: {other}").into()),
    };

    online.pending_traces.retain(|&(g, _), _| g != gid);
    let traces = online.game_traces.remove(&gid).unwrap_or_default();
    let start_gains = online
        .game_start_gains
        .remove(&gid)
        .unwrap_or_else(|| circuit.gains.clone());

    let t_len = traces.len();
    let mut outcome_updates = 0usize;
    if r_end != 0.0 && t_len > 0 {
        let eta_per_move = ONLINE_ETA_OUTCOME / t_len as f64;
        for (idx, trace) in traces.iter().enumerate() {
            let steps_from_end = (t_len - 1 - idx) as i32;
            let discounted = r_end * ONLINE_DISCOUNT_GAMMA.powi(steps_from_end);
            let _ = apply_kc_mbon_update(ctx, circuit, dense, trace, discounted, eta_per_move)?;
            outcome_updates += 1;
        }
        circuit.updates += 1;
        if let Some(meta) = circuit.online_learning.as_mut() {
            meta.online_updates += 1;
        }
    }

    let game_diff = diff_gains(&start_gains, &circuit.gains);
    online.completed_games.insert(gid);
    if let Some(meta) = circuit.online_learning.as_mut() {
        meta.games_completed += 1;
        meta.last_game = Some(LastGameSummary {
            game_id: gid,
            outcome: outcome.into(),
            reason: reason.into(),
            fly_moves: t_len,
            synapses_changed: game_diff.synapses_changed,
            mean_abs_delta: game_diff.mean_abs_delta,
            max_abs_delta: game_diff.max_abs_delta,
        });
    }

    let save_info = if let Some(path) = req
        .save_path
        .as_deref()
        .map(PathBuf::from)
        .or_else(|| ctx.save_path.clone())
    {
        let info = atomic_save_circuit(ctx.graph, circuit, &path)?;
        online.unsaved_updates = 0;
        online.save_status = "保存済み".into();
        info
    } else {
        json!({"saved": false})
    };

    Ok(json!({
        "game_id": gid,
        "outcome": outcome,
        "reason": reason,
        "applied": true,
        "fly_moves_in_game": t_len,
        "outcome_updates": outcome_updates,
        "synapses_changed": game_diff.synapses_changed,
        "mean_abs_delta": game_diff.mean_abs_delta,
        "max_abs_delta": game_diff.max_abs_delta,
        "save": save_info,
        "save_status": online.save_status,
        "gain_stats": gain_stats(circuit),
        "online_learning": circuit.online_learning
    }))
}

fn respond(
    req: &Request,
    ctx: &Ctx,
    circuit: &mut Circuit,
    gains: &mut Vec<f32>,
    online: &mut OnlineState,
) -> Result<Value, Box<dyn Error>> {
    match req.action.as_str() {
        "dopamine" => return run_dopamine(req, ctx, circuit, gains, online),
        "game_end" => return run_game_end(req, ctx, circuit, gains, online),
        "abort_game" => {
            if let Some(gid) = req.game_id {
                online.pending_traces.retain(|&(g, _), _| g != gid);
                online.game_traces.remove(&gid);
                online.game_start_gains.remove(&gid);
            }
            return Ok(json!({"aborted": true, "game_id": req.game_id, "save_status": online.save_status}));
        }
        "save" => {
            let target = req
                .save_path
                .as_deref()
                .map(PathBuf::from)
                .or_else(|| ctx.save_path.clone())
                .ok_or("No save_path configured")?;
            let save_info = atomic_save_circuit(ctx.graph, circuit, &target)?;
            online.unsaved_updates = 0;
            online.save_status = "保存済み".into();
            return Ok(json!({"save": save_info, "save_status": online.save_status, "online_learning": circuit.online_learning}));
        }
        "reload" => {
            let path = req.model_path.as_deref().ok_or("Missing model_path")?;
            let replacement: Circuit = serde_json::from_slice(&fs::read(path)?)?;
            replacement.validate(ctx.graph)?;
            *gains = replacement.dense(ctx.graph);
            *circuit = replacement;
            return Ok(json!({"reloaded": true, "model_path": path}));
        }
        "info" => {
            return Ok(json!({
                "neurons": ctx.graph.ids.len(),
                "edges": ctx.graph.targets.len(),
                "dan_neurons": ctx.dan.len(),
                "kc_mbon_plastic_edges": ctx.kc_mbon_edge_indices.len(),
                "gain_stats": gain_stats(circuit),
                "online_learning": circuit.online_learning,
                "save_status": online.save_status,
                "recovered_from_backup": online.recovered_from_backup
            }));
        }
        _ => {}
    }

    let pos: Chess = if req.fen.is_empty() || req.fen == "startpos" {
        Chess::default()
    } else {
        let fen: Fen = req.fen.parse()?;
        fen.into_position(CastlingMode::Standard)?
    };
    let last_move = parse_last_move(req.last_move.as_deref());

    match req.action.as_str() {
        "think" | "observe" => run_inference(
            &pos,
            last_move,
            req.seed,
            req.game_id,
            ctx,
            circuit,
            gains,
            Some(online),
        ),
        "compare" => {
            let mut neutral = circuit.clone();
            neutral.gains.fill(1.0);
            neutral.samples = 0;
            neutral.updates = 0;
            let neutral_gains = neutral.dense(ctx.graph);
            let before = run_inference(
                &pos,
                last_move,
                req.seed,
                None,
                ctx,
                &neutral,
                &neutral_gains,
                None,
            )?;
            let after = run_inference(&pos, last_move, req.seed, None, ctx, circuit, gains, None)?;
            Ok(json!({ "fen": req.fen, "before": before, "after": after }))
        }
        other => Err(format!("Unknown action: {other}").into()),
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args().collect();
    if !(5..=8).contains(&args.len()) {
        return Err(
            "Usage: fly-chess-demo GRAPH METADATA CIRCUIT ATLAS [SAVE_PATH] [SOURCE_LABEL] [RECOVERED_FLAG]"
                .into(),
        );
    }
    let graph = Graph::read(Path::new(&args[1]))?;
    let atlas: Atlas = serde_json::from_slice(&fs::read(&args[4])?)?;
    if atlas.nodes.iter().any(|node| node.index >= graph.ids.len()) {
        return Err("Atlas index outside graph".into());
    }
    let dan: Vec<usize> = atlas
        .nodes
        .iter()
        .filter(|n| n.group == "dan")
        .map(|n| n.index)
        .collect();
    let pools: Pools = serde_json::from_slice(&fs::read(&args[2])?)?;
    let model_path = Path::new(&args[3]);
    let mut circuit: Circuit = serde_json::from_slice(&fs::read(model_path)?)?;
    circuit.validate(&graph)?;

    let save_path = args.get(5).filter(|s| !s.is_empty()).map(PathBuf::from);
    let source_label = args
        .get(6)
        .filter(|s| !s.is_empty())
        .map(String::as_str)
        .unwrap_or(&args[3]);
    let recovered = args.get(7).map(|s| s == "1" || s == "true").unwrap_or(false);

    if save_path.is_some() {
        ensure_online_meta(&mut circuit, source_label, "");
    }

    let (channels, dopamine_mass) = build_dan_channels(&graph, &dan, &circuit.mbon);
    let (kc_slot, kc_mbon_edge_indices) = build_kc_mbon_indices(&graph, &circuit);
    let mut gains = circuit.dense(&graph);
    let mut online = OnlineState::new(recovered);
    let ctx = Ctx {
        graph: &graph,
        pools: &pools,
        atlas: &atlas,
        dan: &dan,
        channels,
        dopamine_mass,
        kc_slot,
        kc_mbon_edge_indices,
        save_path,
    };

    println!(
        "{}",
        json!({
            "ready": true,
            "neurons": graph.ids.len(),
            "edges": graph.targets.len(),
            "kc_mbon_plastic_edges": ctx.kc_mbon_edge_indices.len(),
            "learning": circuit.info(),
            "online_learning": circuit.online_learning
        })
    );
    io::stdout().flush()?;
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<Request>(&line);
        let request_id = parsed.as_ref().ok().and_then(|r| r.request_id.clone());
        let response = parsed
            .map_err(|e| e.into())
            .and_then(|r| respond(&r, &ctx, &mut circuit, &mut gains, &mut online));
        let mut value = match response {
            Ok(v) => v,
            Err(error) => json!({"error": error.to_string()}),
        };
        value["request_id"] = json!(request_id);
        if value.get("learning").is_none() {
            value["learning"] = circuit.info();
        }
        println!("{value}");
        io::stdout().flush()?;
    }
    Ok(())
}
