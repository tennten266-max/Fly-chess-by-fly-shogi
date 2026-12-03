//! Turn-relative chess position encoder for the MaleCNS spiking neural network.
//! Adapted from Fly Shogi's fixed categorical encoding to represent 64 squares,
//! 6 piece types x 2 sides, castling rights, en passant, side-to-move,
//! halfmove clock, check state, and optional previous move.
use crate::moves::normalize_square;
use shakmaty::{CastlingSide, Chess, Color, Position, Role, Square};

/// Compact non-categorical feature dimension:
/// 64 * 7 (own, P, N, B, R, Q, K) + 4 castling + 8 ep + 2 turn + 8 halfmove + 1 check = 471.
pub const DIM: usize = 64 * 7 + 4 + 8 + 2 + 8 + 1;

/// Fixed categorical feature dimension:
/// 64 * 12 (own/opp x 6 roles) + 4 castling + 8 ep + 2 turn + 8 halfmove + 1 check
/// + 64 last_from + 64 last_to = 919.
pub const CATEGORICAL_DIM: usize = 64 * 12 + 4 + 8 + 2 + 8 + 1 + 64 + 64;

const HALFMOVE_THRESHOLDS: [u32; 8] = [10, 20, 30, 40, 50, 60, 75, 90];

#[inline]
fn role_index(role: Role) -> usize {
    match role {
        Role::Pawn => 0,
        Role::Knight => 1,
        Role::Bishop => 2,
        Role::Rook => 3,
        Role::Queen => 4,
        Role::King => 5,
    }
}

fn write_state_features(pos: &Chess, out: &mut [u8]) {
    let turn = pos.turn();
    let castles = pos.castles();
    // 4 turn-relative castling rights: own K, own Q, opp K, opp Q
    out[0] = u8::from(castles.has(turn, CastlingSide::KingSide));
    out[1] = u8::from(castles.has(turn, CastlingSide::QueenSide));
    out[2] = u8::from(castles.has(!turn, CastlingSide::KingSide));
    out[3] = u8::from(castles.has(!turn, CastlingSide::QueenSide));

    // 8 en passant target file bits (files a..h are preserved under vertical flip)
    if let Some(ep) = pos.legal_ep_square() {
        out[4 + ep.file() as usize] = 1;
    }

    // 2 side-to-move bits
    out[12] = u8::from(turn == Color::White);
    out[13] = u8::from(turn == Color::Black);

    // 8 halfmove clock thermometer bits
    let halfmoves = pos.halfmoves();
    for (i, &thr) in HALFMOVE_THRESHOLDS.iter().enumerate() {
        if halfmoves >= thr {
            out[14 + i] = 1;
        }
    }

    // 1 check indicator
    out[22] = u8::from(pos.is_check());
}

/// Turn-relative square-major compact bits: [own, P, N, B, R, Q, K] + state features.
pub fn encode(pos: &Chess) -> [u8; DIM] {
    let mut bits = [0u8; DIM];
    let turn = pos.turn();
    let board = pos.board();
    for sq in Square::ALL {
        if let Some(piece) = board.piece_at(sq) {
            let norm = normalize_square(sq, turn) as usize;
            let offset = norm * 7;
            bits[offset] = u8::from(piece.color == turn);
            bits[offset + 1 + role_index(piece.role)] = 1;
        }
    }
    write_state_features(pos, &mut bits[64 * 7..]);
    bits
}

/// Fixed conjunction of square, ownership, and piece type + game state + optional last move.
pub fn encode_categorical(pos: &Chess, last_move: Option<(Square, Square)>) -> [u8; CATEGORICAL_DIM] {
    let mut bits = [0u8; CATEGORICAL_DIM];
    let turn = pos.turn();
    let board = pos.board();
    for sq in Square::ALL {
        if let Some(piece) = board.piece_at(sq) {
            let norm = normalize_square(sq, turn) as usize;
            let side = usize::from(piece.color != turn);
            bits[norm * 12 + side * 6 + role_index(piece.role)] = 1;
        }
    }
    write_state_features(pos, &mut bits[768..791]);
    if let Some((from, to)) = last_move {
        let nf = normalize_square(from, turn) as usize;
        let nt = normalize_square(to, turn) as usize;
        bits[791 + nf] = 1;
        bits[791 + 64 + nt] = 1;
    }
    bits
}

#[cfg(test)]
mod tests {
    use super::*;
    use shakmaty::fen::Fen;

    #[test]
    fn initial_position_counts_and_symmetry() {
        let pos = Chess::default();
        let cat = encode_categorical(&pos, None);
        // 32 pieces + 4 castling rights + 1 side-to-move = 37 active features
        assert_eq!(cat.iter().map(|&b| b as usize).sum::<usize>(), 37);

        let compact = encode(&pos);
        // 16 own bits + 32 role bits + 4 castling + 1 side-to-move = 53
        assert_eq!(compact.iter().map(|&b| b as usize).sum::<usize>(), 53);

        // Mirrored Black-to-move initial position has identical board/castling features
        let b_fen: Fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1"
            .parse()
            .unwrap();
        let b_pos: Chess = b_fen.into_position(shakmaty::CastlingMode::Standard).unwrap();
        let b_cat = encode_categorical(&b_pos, None);
        assert_eq!(&cat[..780], &b_cat[..780]);
        assert_eq!(cat[780], 1);
        assert_eq!(b_cat[781], 1);
    }

    #[test]
    fn state_and_last_move_features_encode_correctly() {
        let fen: Fen = "r3k2r/8/8/3pP3/8/8/8/R3K2R w Kq d6 52 30".parse().unwrap();
        let pos: Chess = fen.into_position(shakmaty::CastlingMode::Standard).unwrap();
        let cat = encode_categorical(&pos, Some((Square::D7, Square::D5)));
        // Own kingside (K) = 1, own queenside (Q) = 0, opp kingside (k) = 0, opp queenside (q) = 1
        assert_eq!(&cat[768..772], &[1, 0, 0, 1]);
        // En passant file d = index 3
        assert_eq!(cat[772 + 3], 1);
        // Halfmove 52 -> thresholds 10, 20, 30, 40, 50 are active (5 bits)
        assert_eq!(&cat[782..790], &[1, 1, 1, 1, 1, 0, 0, 0]);
        // Last move d7 -> d5
        assert_eq!(cat[791 + Square::D7 as usize], 1);
        assert_eq!(cat[791 + 64 + Square::D5 as usize], 1);
    }
}
