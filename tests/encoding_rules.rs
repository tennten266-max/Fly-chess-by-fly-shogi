use fly_chess_lab::{encoding, moves};
use shakmaty::{CastlingMode, Chess, Color, Position, Square, fen::Fen};

#[test]
fn chess_encoding_and_move_labels_cover_special_rules() {
    // Castling + en passant + promotion + check
    let fen: Fen = "r3k2r/1P6/8/3pP3/8/8/8/R3K2R w KQkq d6 12 20".parse().unwrap();
    let pos: Chess = fen.into_position(CastlingMode::Standard).unwrap();

    let bits = encoding::encode_categorical(&pos, Some((Square::D7, Square::D5)));
    assert_eq!(bits.len(), encoding::CATEGORICAL_DIM);
    // Castling rights KQkq all 1
    assert_eq!(&bits[768..772], &[1, 1, 1, 1]);
    // En passant file d = 3
    assert_eq!(bits[772 + 3], 1);
    // Halfmove 12 -> >=10 active, >=20 inactive
    assert_eq!(bits[782], 1);
    assert_eq!(bits[783], 0);

    // Every legal move maps to a valid, unique compact label in 0..NUM_MOVE_LABELS
    let legal = pos.legal_moves();
    let mut seen = std::collections::HashSet::new();
    for m in &legal {
        let lbl = moves::move_to_label(m, pos.turn()).expect("legal move must have label");
        assert!(lbl < moves::NUM_MOVE_LABELS);
        assert!(seen.insert(lbl), "duplicate label {lbl}");
    }
}

#[test]
fn check_bit_activates_when_king_is_in_check() {
    let fen: Fen = "4k3/8/8/8/8/8/4r3/4K3 w - - 0 1".parse().unwrap();
    let pos: Chess = fen.into_position(CastlingMode::Standard).unwrap();
    assert!(pos.is_check());
    let bits = encoding::encode_categorical(&pos, None);
    assert_eq!(bits[790], 1);
    assert_eq!(encoding::encode(&pos)[64 * 7 + 22], 1);
}

#[test]
fn black_and_white_castling_labels_align_after_turn_mirroring() {
    let w_fen: Fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1".parse().unwrap();
    let w_pos: Chess = w_fen.into_position(CastlingMode::Standard).unwrap();
    let w_oo = moves::parse_uci_legal(&w_pos, "e1g1").unwrap();
    let w_ooo = moves::parse_uci_legal(&w_pos, "e1c1").unwrap();

    let b_fen: Fen = "r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1".parse().unwrap();
    let b_pos: Chess = b_fen.into_position(CastlingMode::Standard).unwrap();
    let b_oo = moves::parse_uci_legal(&b_pos, "e8g8").unwrap();
    let b_ooo = moves::parse_uci_legal(&b_pos, "e8c8").unwrap();

    assert_eq!(
        moves::move_to_label(&w_oo, Color::White),
        moves::move_to_label(&b_oo, Color::Black)
    );
    assert_eq!(
        moves::move_to_label(&w_ooo, Color::White),
        moves::move_to_label(&b_ooo, Color::Black)
    );
}
