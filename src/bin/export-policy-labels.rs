//! Export legal chess move compact labels for a JSONL file of FEN positions.
use fly_chess_lab::moves;
use serde_json::{Value, json};
use shakmaty::{CastlingMode, Chess, Position, fen::Fen};
use std::{
    error::Error,
    fs::File,
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
};

fn main() -> Result<(), Box<dyn Error>> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 3 {
        return Err("Usage: export-policy-labels INPUT_JSONL OUTPUT_JSONL".into());
    }
    let reader = BufReader::new(File::open(Path::new(&args[1]))?);
    let mut writer = BufWriter::new(File::create(Path::new(&args[2]))?);
    for (line_no, line) in reader.lines().enumerate() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let mut row: Value = serde_json::from_str(&line)?;
        let fen_str = row["fen"]
            .as_str()
            .ok_or_else(|| format!("Missing fen on line {}", line_no + 1))?;
        let fen: Fen = fen_str.parse()?;
        let pos: Chess = fen.into_position(CastlingMode::Standard)?;
        let legal_labels: Vec<_> = pos
            .legal_moves()
            .iter()
            .map(|m| {
                let label = moves::move_to_label(m, pos.turn()).expect("valid compact label");
                let uci = moves::move_to_uci(m);
                json!([label, uci])
            })
            .collect();
        row["legal_labels"] = Value::Array(legal_labels);
        writeln!(writer, "{row}")?;
    }
    writer.flush()?;
    Ok(())
}
