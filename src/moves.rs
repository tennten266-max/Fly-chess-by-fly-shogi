//! Compact, turn-relative chess move label table (1,880 geometrically possible moves).
//! Adapted from Fly Shogi's compact move label architecture for standard chess.
use shakmaty::{Chess, Color, Move, Position, Role, Square, uci::UciMove};
use std::sync::OnceLock;

pub const NUM_MOVE_LABELS: usize = 1880;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MoveLabelInfo {
    pub from: u8,
    pub to: u8,
    /// 0..8 = queen rays (N, NE, E, SE, S, SW, W, NW), 8..16 = knight jumps.
    pub dir_class: u8,
    /// 0 = none, 1 = Queen, 2 = Rook, 3 = Bishop, 4 = Knight.
    pub promo: u8,
    pub is_castle_like: bool,
}

struct MoveTable {
    info: Vec<MoveLabelInfo>,
    /// lookup[from * 64 + to] -> base (non-promotion) label, or u16::MAX if impossible.
    base_lookup: [u16; 64 * 64],
    /// promo_lookup[(from_file * 8 + to_file) * 4 + (promo - 1)] -> label, or u16::MAX.
    promo_lookup: [u16; 64 * 4],
}

fn direction_class(df: i8, dr: i8) -> Option<u8> {
    if df == 0 && dr > 0 {
        Some(0) // N
    } else if df > 0 && dr > 0 && df == dr {
        Some(1) // NE
    } else if df > 0 && dr == 0 {
        Some(2) // E
    } else if df > 0 && dr < 0 && df == -dr {
        Some(3) // SE
    } else if df == 0 && dr < 0 {
        Some(4) // S
    } else if df < 0 && dr < 0 && df == dr {
        Some(5) // SW
    } else if df < 0 && dr == 0 {
        Some(6) // W
    } else if df < 0 && dr > 0 && -df == dr {
        Some(7) // NW
    } else {
        let knight_deltas: [(i8, i8); 8] = [
            (1, 2),
            (2, 1),
            (2, -1),
            (1, -2),
            (-1, -2),
            (-2, -1),
            (-2, 1),
            (-1, 2),
        ];
        knight_deltas
            .iter()
            .position(|&d| d == (df, dr))
            .map(|idx| 8 + idx as u8)
    }
}

fn table() -> &'static MoveTable {
    static TABLE: OnceLock<MoveTable> = OnceLock::new();
    TABLE.get_or_init(|| {
        let mut info = Vec::with_capacity(NUM_MOVE_LABELS);
        let mut base_lookup = [u16::MAX; 64 * 64];
        let mut promo_lookup = [u16::MAX; 64 * 4];

        // 1) All 1,792 geometrically possible (from, to) queen-ray or knight-jump moves.
        for from in 0u8..64 {
            let ff = (from % 8) as i8;
            let fr = (from / 8) as i8;
            for to in 0u8..64 {
                if from == to {
                    continue;
                }
                let tf = (to % 8) as i8;
                let tr = (to / 8) as i8;
                if let Some(dir_class) = direction_class(tf - ff, tr - fr) {
                    let idx = info.len() as u16;
                    let is_castle_like = from == 4 && (to == 6 || to == 2);
                    info.push(MoveLabelInfo {
                        from,
                        to,
                        dir_class,
                        promo: 0,
                        is_castle_like,
                    });
                    base_lookup[from as usize * 64 + to as usize] = idx;
                }
            }
        }
        debug_assert_eq!(info.len(), 1792);

        // 2) All 88 pawn promotion moves: rank 6 (7th rank) -> rank 7 (8th rank), |df| <= 1.
        for ff in 0u8..8 {
            let from = 6 * 8 + ff;
            for tf in ff.saturating_sub(1)..=(ff + 1).min(7) {
                let to = 7 * 8 + tf;
                let dir_class = direction_class(tf as i8 - ff as i8, 1).unwrap();
                for promo in 1u8..=4 {
                    let idx = info.len() as u16;
                    info.push(MoveLabelInfo {
                        from,
                        to,
                        dir_class,
                        promo,
                        is_castle_like: false,
                    });
                    promo_lookup[(ff as usize * 8 + tf as usize) * 4 + (promo as usize - 1)] = idx;
                }
            }
        }
        debug_assert_eq!(info.len(), NUM_MOVE_LABELS);

        MoveTable {
            info,
            base_lookup,
            promo_lookup,
        }
    })
}

/// Normalize a square into turn-relative coordinates (vertical flip for Black).
#[inline]
pub fn normalize_square(sq: Square, turn: Color) -> Square {
    if turn == Color::Black {
        sq.flip_vertical()
    } else {
        sq
    }
}

/// Extract standard UCI (from, to, promotion) for a legal shakmaty Move.
pub fn move_endpoints(mv: &Move) -> (Square, Square, Option<Role>) {
    let uci = UciMove::from_standard(mv);
    match uci {
        UciMove::Normal {
            from,
            to,
            promotion,
        } => (from, to, promotion),
        _ => unreachable!("Standard chess only produces Normal UCI moves"),
    }
}

pub fn move_to_uci(mv: &Move) -> String {
    UciMove::from_standard(mv).to_string()
}

pub fn move_to_label(mv: &Move, turn: Color) -> Option<usize> {
    let (from_sq, to_sq, promo) = move_endpoints(mv);
    let from = normalize_square(from_sq, turn) as usize;
    let to = normalize_square(to_sq, turn) as usize;
    let tbl = table();
    if let Some(role) = promo {
        let p = match role {
            Role::Queen => 0,
            Role::Rook => 1,
            Role::Bishop => 2,
            Role::Knight => 3,
            _ => return None,
        };
        if from / 8 != 6 || to / 8 != 7 {
            return None;
        }
        let idx = tbl.promo_lookup[((from % 8) * 8 + (to % 8)) * 4 + p];
        (idx != u16::MAX).then_some(idx as usize)
    } else {
        let idx = tbl.base_lookup[from * 64 + to];
        (idx != u16::MAX).then_some(idx as usize)
    }
}

pub fn label_info(label: usize) -> MoveLabelInfo {
    table().info[label]
}

pub fn parse_uci_legal(pos: &Chess, uci_str: &str) -> Option<Move> {
    let uci: UciMove = uci_str.parse().ok()?;
    let mv = uci.to_move(pos).ok()?;
    pos.legal_moves().into_iter().find(|m| m == &mv)
}

#[cfg(test)]
mod tests {
    use super::*;
    use shakmaty::fen::Fen;

    #[test]
    fn table_size_and_initial_position_labels() {
        assert_eq!(table().info.len(), NUM_MOVE_LABELS);
        let pos = Chess::default();
        let moves = pos.legal_moves();
        assert_eq!(moves.len(), 20);
        let mut labels: Vec<_> = moves
            .iter()
            .map(|m| move_to_label(m, pos.turn()).expect("valid label"))
            .collect();
        labels.sort_unstable();
        labels.dedup();
        assert_eq!(labels.len(), 20);
        assert!(labels.iter().all(|&l| l < NUM_MOVE_LABELS));
    }

    #[test]
    fn promotions_castling_and_en_passant_all_map_uniquely() {
        // Position with castling, promotion, and en passant possible.
        let fen: Fen = "r3k2r/1P6/8/3pP3/8/8/8/R3K2R w KQkq d6 0 1".parse().unwrap();
        let pos: Chess = fen.into_position(shakmaty::CastlingMode::Standard).unwrap();
        let moves = pos.legal_moves();
        let mut labels: Vec<_> = moves
            .iter()
            .map(|m| move_to_label(m, pos.turn()).expect("every legal move has a label"))
            .collect();
        let n = labels.len();
        labels.sort_unstable();
        labels.dedup();
        assert_eq!(labels.len(), n);

        // Verify kingside & queenside castling and all 4 promotions are present.
        for uci in ["e1g1", "e1c1", "e5d6", "b7b8q", "b7b8r", "b7b8b", "b7b8n", "b7a8q"] {
            let mv = parse_uci_legal(&pos, uci).unwrap_or_else(|| panic!("expected legal {uci}"));
            let label = move_to_label(&mv, pos.turn()).unwrap();
            assert!(label < NUM_MOVE_LABELS);
        }
    }

    #[test]
    fn black_vertical_mirroring_matches_white() {
        let w_pos = Chess::default();
        let w_e2e4 = parse_uci_legal(&w_pos, "e2e4").unwrap();
        let w_label = move_to_label(&w_e2e4, Color::White).unwrap();

        let b_fen: Fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1".parse().unwrap();
        let b_pos: Chess = b_fen.into_position(shakmaty::CastlingMode::Standard).unwrap();
        let b_e7e5 = parse_uci_legal(&b_pos, "e7e5").unwrap();
        let b_label = move_to_label(&b_e7e5, Color::Black).unwrap();

        assert_eq!(w_label, b_label);
    }
}
