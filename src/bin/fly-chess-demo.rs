//! Persistent JSON-lines worker for Fly Chess (MaleCNS spiking neural network).
//! Supports:
//! - "think": run the MaleCNS spiking circuit on a FEN position and pick a legal chess move
//! - "observe": run the MaleCNS circuit and return full neural telemetry + candidate rankings
//! - "compare": run both the neutral (gain=1.0) and current circuit on the same FEN
//! - "reload": load a different trained circuit JSON checkpoint at runtime
use fly_chess_lab::{encoding, lif::Graph, moves, plasticity::Circuit};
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
    allow_neutral_fallback: bool,
}

fn default_seed() -> u64 {
    101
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
            } => "Checkmate (White wins)".into(),
            Outcome::Decisive {
                winner: Color::Black,
            } => "Checkmate (Black wins)".into(),
            Outcome::Draw => {
                if p.legal_moves().is_empty() {
                    "Stalemate".into()
                } else {
                    "Draw (insufficient material)".into()
                }
            }
        });
    }
    if p.halfmoves() >= 100 {
        return Some("Draw (50-move rule)".into());
    }
    None
}

fn run_inference(
    p: &Chess,
    last_move: Option<(Square, Square)>,
    seed: u64,
    graph: &Graph,
    pools: &Pools,
    circuit: &Circuit,
    gains: &[f32],
    atlas: &Atlas,
    allow_neutral_fallback: bool,
) -> Result<Value, Box<dyn Error>> {
    let began = Instant::now();
    let legal_moves = p.legal_moves();
    if legal_moves.is_empty() {
        return Ok(json!({
            "move": null,
            "terminal": terminal_reason(p),
            "legal": [],
            "learning": circuit.info()
        }));
    }

    let active_features = if circuit.categorical_input {
        encoding::encode_categorical(p, last_move)
            .iter()
            .filter(|&&b| b != 0)
            .count()
    } else {
        encoding::encode(p).iter().filter(|&&b| b != 0).count()
    };

    let result = circuit.run(graph, &pools.input_pool, p, last_move, seed, gains)?;
    let scores = circuit.logits(graph, result.policy_counts());
    let mut ranked: Vec<_> = legal_moves
        .iter()
        .map(|m| {
            let label = moves::move_to_label(m, p.turn()).expect("valid compact label");
            (label, moves::move_to_uci(m), scores[label])
        })
        .collect();
    ranked.sort_by(|a, b| b.2.total_cmp(&a.2).then(a.0.cmp(&b.0)));

    let is_neutral = ranked.len() > 1 && (ranked[0].2 - ranked.last().unwrap().2).abs() <= 1e-12;
    let max_logit = ranked[0].2 / 0.02;
    let total_exp: f64 = ranked
        .iter()
        .map(|r| ((r.2 / 0.02) - max_logit).exp())
        .sum();
    let predicted_reward = 0.9 / total_exp + 0.1 / ranked.len() as f64;

    let chosen_uci = if is_neutral && !allow_neutral_fallback {
        // Still pick deterministically among legal moves if requested, or report neutral tie.
        ranked[0].1.clone()
    } else {
        ranked[0].1.clone()
    };

    let candidates: Vec<_> = ranked
        .iter()
        .take(8)
        .map(|r| {
            let prob = ((r.2 / 0.02) - max_logit).exp() / total_exp;
            json!({
                "move": r.1,
                "label": r.0,
                "score": r.2,
                "prob": prob
            })
        })
        .collect();

    let mut mbon_neurons: Vec<_> = circuit
        .mbon
        .iter()
        .map(|&i| (graph.ids[i], result.counts[i]))
        .collect();
    mbon_neurons.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));

    let kc_spikes: u64 = circuit.kc.iter().map(|&i| result.counts[i] as u64).sum();
    let kc_active = circuit.kc.iter().filter(|&&i| result.counts[i] > 0).count();
    let mbon_spikes: u64 = circuit.mbon.iter().map(|&i| result.counts[i] as u64).sum();
    let mbon_active = circuit
        .mbon
        .iter()
        .filter(|&&i| result.counts[i] > 0)
        .count();
    let mbon_activity = circuit.activity(graph, result.policy_counts());
    let mean_abs_mbon_drive = if mbon_activity.is_empty() {
        0.0
    } else {
        mbon_activity.iter().map(|x| x.abs()).sum::<f64>() / mbon_activity.len() as f64
    };

    let bins: Vec<_> = result
        .policy_counts()
        .chunks(graph.ids.len())
        .map(|counts| {
            atlas
                .nodes
                .iter()
                .map(|node| counts[node.index])
                .collect::<Vec<_>>()
        })
        .collect();
    let population: Vec<u64> = result
        .policy_counts()
        .chunks(graph.ids.len())
        .map(|counts| counts.iter().map(|&c| c as u64).sum())
        .collect();

    let telemetry = json!({
        "elapsed_ms": began.elapsed().as_secs_f64() * 1000.0,
        "simulation_ms": circuit.steps as f64 * 0.1,
        "observation_start_ms": circuit.observation_start as f64 * 0.1,
        "brain_activity": bins,
        "population_activity": population,
        "neurons": graph.ids.len(),
        "edges": graph.targets.len(),
        "active_features": active_features,
        "spiking_neurons": result.counts.iter().filter(|&&c| c > 0).count(),
        "total_spikes": result.counts.iter().map(|&c| c as u64).sum::<u64>(),
        "kc_spikes": kc_spikes,
        "kc_active": kc_active,
        "output_spikes": mbon_spikes,
        "output_active": mbon_active,
        "mean_abs_mbon_drive": mean_abs_mbon_drive,
        "is_neutral_tie": is_neutral,
        "candidates": candidates,
        "top_neurons": mbon_neurons.iter().take(24).map(|&(id, count)| json!({"id": id.to_string(), "count": count})).collect::<Vec<_>>(),
        "learning": circuit.info()
    });

    Ok(json!({
        "move": chosen_uci,
        "predicted_reward": predicted_reward,
        "is_neutral_tie": is_neutral,
        "legal_count": legal_moves.len(),
        "telemetry": telemetry,
        "learning": circuit.info()
    }))
}

fn respond(
    req: Request,
    graph: &Graph,
    pools: &Pools,
    circuit: &mut Circuit,
    gains: &mut Vec<f32>,
    atlas: &Atlas,
) -> Result<Value, Box<dyn Error>> {
    if req.action == "reload" {
        let path = req.model_path.as_deref().ok_or("Missing model_path")?;
        let replacement: Circuit = serde_json::from_slice(&fs::read(path)?)?;
        replacement.validate(graph)?;
        *gains = replacement.dense(graph);
        *circuit = replacement;
        return Ok(json!({"reloaded": true, "model_path": path, "learning": circuit.info()}));
    }

    if req.action == "info" {
        return Ok(json!({
            "neurons": graph.ids.len(),
            "edges": graph.targets.len(),
            "learning": circuit.info()
        }));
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
            graph,
            pools,
            circuit,
            gains,
            atlas,
            req.allow_neutral_fallback,
        ),
        "compare" => {
            let mut neutral = circuit.clone();
            neutral.gains.fill(1.0);
            neutral.samples = 0;
            neutral.updates = 0;
            let neutral_gains = neutral.dense(graph);
            let before = run_inference(
                &pos,
                last_move,
                req.seed,
                graph,
                pools,
                &neutral,
                &neutral_gains,
                atlas,
                true,
            )?;
            let after = run_inference(
                &pos,
                last_move,
                req.seed,
                graph,
                pools,
                circuit,
                gains,
                atlas,
                true,
            )?;
            Ok(json!({
                "fen": req.fen,
                "before": before,
                "after": after,
                "learning": circuit.info()
            }))
        }
        _ => Err(format!("Unknown action: {}", req.action).into()),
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
    let pools: Pools = serde_json::from_slice(&fs::read(&args[2])?)?;
    let model_path = Path::new(&args[3]);
    let mut circuit: Circuit = serde_json::from_slice(&fs::read(model_path)?)?;
    circuit.validate(&graph)?;
    let mut gains = circuit.dense(&graph);
    let mut stamp = fs::metadata(model_path)?.modified()?;
    println!(
        "{}",
        json!({"ready":true,"neurons":graph.ids.len(),"edges":graph.targets.len(),"learning":circuit.info()})
    );
    io::stdout().flush()?;
    for line in io::stdin().lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        if let Ok(meta) = fs::metadata(model_path) {
            if let Ok(next) = meta.modified() {
                if next != stamp {
                    if let Ok(bytes) = fs::read(model_path) {
                        if let Ok(replacement) = serde_json::from_slice::<Circuit>(&bytes) {
                            if replacement.validate(&graph).is_ok() {
                                gains = replacement.dense(&graph);
                                circuit = replacement;
                                stamp = next;
                            }
                        }
                    }
                }
            }
        }
        let response = serde_json::from_str::<Request>(&line)
            .map_err(|e| e.into())
            .and_then(|r| respond(r, &graph, &pools, &mut circuit, &mut gains, &atlas));
        println!(
            "{}",
            match response {
                Ok(mut value) => {
                    if value.get("learning").is_none() {
                        value["learning"] = circuit.info();
                    }
                    value
                }
                Err(error) => json!({"error": error.to_string()}),
            }
        );
        io::stdout().flush()?;
    }
    Ok(())
}
