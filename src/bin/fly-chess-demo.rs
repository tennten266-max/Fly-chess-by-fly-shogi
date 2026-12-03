//! Persistent JSON-lines worker for Fly Chess (MaleCNS spiking neural network).
//!
//! Actions:
//! - "think":   run the spiking circuit on a FEN and choose a legal move from MBON readout.
//!              No external engine is consulted. The response carries the real recorded
//!              spike counts and the MBON drive that produced the decision.
//! - "compare": run the neutral (gain=1.0) and current circuit on the same FEN (tooling/tests).
//! - "reload":  load a different circuit checkpoint.
//! - "info":    connectome / model metadata.
use fly_chess_lab::{encoding, lif::{self, Graph}, moves, plasticity::Circuit};
use serde::Deserialize;
use serde_json::{Value, json};
use shakmaty::{CastlingMode, Chess, Color, Outcome, Position, Square, fen::Fen};
use std::{
    error::Error,
    fs,
    io::{self, BufRead, Write},
    path::Path,
    time::Instant,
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
}

/// Peak artificial firing rate injected into each DAN at reward = 1.0.
const DA_MAX_RATE_HZ: f64 = 400.0;

fn default_seed() -> u64 {
    101
}

/// Context shared by every inference request.
struct Ctx<'a> {
    graph: &'a Graph,
    pools: &'a Pools,
    atlas: &'a Atlas,
    /// Graph indices of dopaminergic neurons present in the atlas (may be empty).
    dan: &'a [usize],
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
    ctx: &Ctx,
    circuit: &Circuit,
    gains: &[f32],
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

    // Only legal moves are scored: the readout can never yield an illegal move.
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
        // Every legal move has the same MBON score (e.g. untrained gain=1.0 circuit).
        "tie_break_lowest_label"
    } else {
        "snn_argmax"
    };

    let max_logit = ranked[0].2 / 0.02;
    let total_exp: f64 = ranked.iter().map(|r| (r.2 / 0.02 - max_logit).exp()).sum();
    let predicted_reward = 0.9 / total_exp + 0.1 / ranked.len() as f64;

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
        "learning": circuit.info()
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

/// Deliver one dopamine signal: inject artificial spike events into the DANs at a rate
/// proportional to `reward`, then simulate the connected circuit so the signal propagates
/// through the existing DAN synapses. Injected events (artificial) and recorded spikes
/// (neurons firing in the simulation) are reported separately. Synaptic gains are NOT
/// modified (no plasticity during play).
fn run_dopamine(
    reward: f64,
    seed: u64,
    ctx: &Ctx,
    circuit: &Circuit,
    gains: &[f32],
) -> Result<Value, Box<dyn Error>> {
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
    let stim_seed = lif::mix(seed ^ 0xDA0D_A0DA);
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
    let result = lif::simulate_gains_window(graph, &cfg, Some(gains), bins, 0)?;
    let counts = result.policy_counts();

    // Synaptic transmission actually delivered by DAN spikes in this simulation:
    // sum over DAN output edges of (DAN spikes x signed contacts x gain).
    let mut received = vec![0.0f64; n];
    for &d in ctx.dan {
        let c = result.counts[d] as f64;
        if c == 0.0 {
            continue;
        }
        for e in graph.offsets[d]..graph.offsets[d + 1] {
            received[graph.targets[e] as usize] += c * graph.weights[e] as f64 * gains[e] as f64;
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
            "plasticity": "none: synaptic gains are fixed during play"
        }
    }))
}

fn respond(
    req: &Request,
    ctx: &Ctx,
    circuit: &mut Circuit,
    gains: &mut Vec<f32>,
) -> Result<Value, Box<dyn Error>> {
    match req.action.as_str() {
        "dopamine" => {
            let reward = req.reward.ok_or("Missing reward")?;
            return run_dopamine(reward, req.seed, ctx, circuit, gains);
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
                "gain_stats": gain_stats(circuit)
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
        "think" | "observe" => run_inference(&pos, last_move, req.seed, ctx, circuit, gains),
        "compare" => {
            let mut neutral = circuit.clone();
            neutral.gains.fill(1.0);
            neutral.samples = 0;
            neutral.updates = 0;
            let neutral_gains = neutral.dense(ctx.graph);
            let before = run_inference(&pos, last_move, req.seed, ctx, &neutral, &neutral_gains)?;
            let after = run_inference(&pos, last_move, req.seed, ctx, circuit, gains)?;
            Ok(json!({ "fen": req.fen, "before": before, "after": after }))
        }
        other => Err(format!("Unknown action: {other}").into()),
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 5 {
        return Err("Usage: fly-chess-demo GRAPH METADATA CIRCUIT ATLAS".into());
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
    let mut gains = circuit.dense(&graph);
    let ctx = Ctx {
        graph: &graph,
        pools: &pools,
        atlas: &atlas,
        dan: &dan,
    };
    println!(
        "{}",
        json!({"ready": true, "neurons": graph.ids.len(), "edges": graph.targets.len(), "learning": circuit.info()})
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
            .and_then(|r| respond(&r, &ctx, &mut circuit, &mut gains));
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
