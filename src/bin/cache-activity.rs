//! Record full-circuit presynaptic activity for bounded synapse optimization (Chess).
use fly_chess_lab::{lif::Graph, moves, plasticity::Circuit};
use serde::Deserialize;
use serde_json::json;
use shakmaty::{CastlingMode, Chess, Position, Square, fen::Fen};
use std::{
    error::Error,
    fs,
    io::{BufWriter, Write},
    path::Path,
};

#[derive(Deserialize)]
struct Pools {
    input_pool: Vec<usize>,
}

#[derive(Deserialize)]
struct Teacher {
    fen: String,
    seed: u64,
    target: usize,
    split: String,
    #[serde(default)]
    last_move: Option<String>,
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

fn main() -> Result<(), Box<dyn Error>> {
    let a: Vec<_> = std::env::args().collect();
    if a.len() != 6 {
        return Err("Usage: cache-activity GRAPH METADATA MODEL TEACHERS OUTPUT_DIR".into());
    }
    let graph = Graph::read(Path::new(&a[1]))?;
    let pools: Pools = serde_json::from_slice(&fs::read(&a[2])?)?;
    let model: Circuit = serde_json::from_slice(&fs::read(&a[3])?)?;
    model.validate(&graph)?;
    let teachers: Vec<Teacher> = fs::read_to_string(&a[4])?
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(serde_json::from_str)
        .collect::<Result<_, _>>()?;
    if !teachers.iter().any(|r| r.split == "train")
        || !teachers.iter().any(|r| r.split == "validation")
    {
        return Err("Both train and validation positions are required".into());
    }
    let output = Path::new(&a[5]);
    fs::create_dir(output)?;
    fs::copy(&a[3], output.join("initial.json"))?;
    fs::copy(&a[4], output.join("teachers.jsonl"))?;
    let partial = output.join("spikes.partial.bin");
    let mut stream = BufWriter::new(fs::File::create(&partial)?);
    let dense = model.dense(&graph);
    let mut completed = 0;
    for chunk in teachers.chunks(8) {
        let batch = std::thread::scope(|scope| {
            let handles: Vec<_> = chunk
                .iter()
                .map(|row| {
                    let (graph, model, pools, dense) = (&graph, &model, &pools, &dense);
                    scope.spawn(move || -> Result<Vec<u8>, String> {
                        if !["train", "validation"].contains(&row.split.as_str()) {
                            return Err("Invalid split".into());
                        }
                        let fen: Fen = row.fen.parse().map_err(|e| format!("Invalid FEN: {e}"))?;
                        let position: Chess = fen
                            .into_position(CastlingMode::Standard)
                            .map_err(|e| format!("Illegal position: {e}"))?;
                        let legal = position.legal_moves();
                        if !legal
                            .iter()
                            .any(|m| moves::move_to_label(m, position.turn()) == Some(row.target))
                        {
                            return Err("Illegal teacher target".into());
                        }
                        let lm = parse_last_move(row.last_move.as_deref());
                        let response =
                            model.run(graph, &pools.input_pool, &position, lm, row.seed, dense)?;
                        let mut counts =
                            Vec::with_capacity(model.time_bins * model.source_neurons().len());
                        for bin in 0..model.time_bins {
                            for &source in model.source_neurons() {
                                counts.push(
                                    u8::try_from(
                                        response.policy_counts()[bin * graph.ids.len() + source],
                                    )
                                    .map_err(|_| "Spike count overflow")?,
                                );
                            }
                        }
                        Ok(counts)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().map_err(|_| "Cache worker panicked".to_string())?)
                .collect::<Result<Vec<_>, String>>()
        })?;
        for counts in batch {
            stream.write_all(&counts)?;
            completed += 1;
        }
        if completed % 256 == 0 || completed == teachers.len() {
            println!(
                "{}",
                json!({"stage":"cache", "records":completed, "total":teachers.len()})
            );
        }
    }
    stream.flush()?;
    drop(stream);
    fs::rename(partial, output.join("spikes.bin"))?;
    Ok(())
}
