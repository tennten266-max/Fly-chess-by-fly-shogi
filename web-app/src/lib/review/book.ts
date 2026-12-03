// Common opening lines up to ~6-12 plies for opening book classification.
// Moves stored as space-separated SAN prefixes or FEN keys.

export interface OpeningInfo {
  eco: string;
  name: string;
  moves: string[]; // sequence of SAN moves
}

export const OPENINGS: OpeningInfo[] = [
  // King's Pawn
  { eco: "C50", name: "Italian Game", moves: ["e4", "e5", "Nf3", "Nc6", "Bc4"] },
  { eco: "C50", name: "Italian Game: Giuoco Pianissimo", moves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "d3", "Nf6"] },
  { eco: "C53", name: "Italian Game: Giuoco Piano", moves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3", "Nf6", "d4", "exd4", "cxd4"] },
  { eco: "C55", name: "Two Knights Defense", moves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "d3"] },
  { eco: "C57", name: "Two Knights: Fried Liver / Knight Attack", moves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "Ng5", "d5", "exd5"] },
  { eco: "C51", name: "Evans Gambit", moves: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "b4", "Bxb4", "c3"] },
  { eco: "C47", name: "Four Knights Game", moves: ["e4", "e5", "Nf3", "Nc6", "Nc3", "Nf6", "Bb5", "Bb4"] },
  { eco: "C46", name: "Three Knights Game", moves: ["e4", "e5", "Nf3", "Nc6", "Nc3", "Bc5"] },
  { eco: "C60", name: "Ruy Lopez", moves: ["e4", "e5", "Nf3", "Nc6", "Bb5"] },
  { eco: "C65", name: "Ruy Lopez: Berlin Defense", moves: ["e4", "e5", "Nf3", "Nc6", "Bb5", "Nf6", "O-O", "Nxe4"] },
  { eco: "C70", name: "Ruy Lopez: Morphy Defense", moves: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"] },
  { eco: "C80", name: "Ruy Lopez: Open", moves: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Nxe4"] },
  { eco: "C88", name: "Ruy Lopez: Closed", moves: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O", "Be7", "Re1", "b5", "Bb3", "d6", "c3", "O-O"] },
  { eco: "C45", name: "Scotch Game", moves: ["e4", "e5", "Nf3", "Nc6", "d4", "exd4", "Nxd4"] },
  { eco: "C45", name: "Scotch Game: Schmidt Variation", moves: ["e4", "e5", "Nf3", "Nc6", "d4", "exd4", "Nxd4", "Nf6", "Nxc6", "bxc6"] },
  { eco: "C45", name: "Scotch Game: Classical", moves: ["e4", "e5", "Nf3", "Nc6", "d4", "exd4", "Nxd4", "Bc5", "Be3", "Qf6"] },
  { eco: "C45", name: "Scotch Game: Mieses / Nxd4", moves: ["e4", "e5", "Nf3", "Nc6", "d4", "exd4", "Nxd4", "Nxd4", "Qxd4"] },
  { eco: "C44", name: "King's Pawn: Ponziani", moves: ["e4", "e5", "Nf3", "Nc6", "c3", "Nf6", "d4"] },
  { eco: "C23", name: "Bishop's Opening", moves: ["e4", "e5", "Bc4", "Nf6", "d3"] },
  { eco: "C24", name: "Bishop's Opening: Boi", moves: ["e4", "e5", "Bc4", "Bc5", "Nc3", "Nf6"] },
  { eco: "C25", name: "Vienna Game", moves: ["e4", "e5", "Nc3", "Nf6", "f4", "d5"] },
  { eco: "C30", name: "King's Gambit", moves: ["e4", "e5", "f4", "exf4", "Nf3"] },
  { eco: "C42", name: "Petrov's Defense", moves: ["e4", "e5", "Nf3", "Nf6", "Nxe5", "d6", "Nf3", "Nxe4"] },
  { eco: "C41", name: "Philidor Defense", moves: ["e4", "e5", "Nf3", "d6", "d4", "exd4", "Nxd4"] },
  { eco: "C20", name: "King's Pawn Game", moves: ["e4", "e5"] },

  // Sicilian
  { eco: "B20", name: "Sicilian Defense", moves: ["e4", "c5"] },
  { eco: "B21", name: "Sicilian: Smith-Morra Gambit", moves: ["e4", "c5", "d4", "cxd4", "c3"] },
  { eco: "B22", name: "Sicilian: Alapin", moves: ["e4", "c5", "c3"] },
  { eco: "B23", name: "Sicilian: Closed", moves: ["e4", "c5", "Nc3"] },
  { eco: "B27", name: "Sicilian: Open", moves: ["e4", "c5", "Nf3"] },
  { eco: "B33", name: "Sicilian: Sveshnikov", moves: ["e4", "c5", "Nf3", "Nc6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "e5"] },
  { eco: "B90", name: "Sicilian: Najdorf", moves: ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6"] },
  { eco: "B70", name: "Sicilian: Dragon", moves: ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "g6"] },
  { eco: "B80", name: "Sicilian: Scheveningen", moves: ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "e6"] },

  // French & Caro-Kann
  { eco: "C00", name: "French Defense", moves: ["e4", "e6"] },
  { eco: "C01", name: "French: Exchange", moves: ["e4", "e6", "d4", "d5", "exd5", "exd5"] },
  { eco: "C02", name: "French: Advance", moves: ["e4", "e6", "d4", "d5", "e5"] },
  { eco: "C10", name: "French: Paulsen", moves: ["e4", "e6", "d4", "d5", "Nc3"] },
  { eco: "C11", name: "French: Classical", moves: ["e4", "e6", "d4", "d5", "Nc3", "Nf6"] },
  { eco: "C15", name: "French: Winawer", moves: ["e4", "e6", "d4", "d5", "Nc3", "Bb4"] },
  { eco: "C05", name: "French: Tarrasch", moves: ["e4", "e6", "d4", "d5", "Nd2"] },
  { eco: "B10", name: "Caro-Kann Defense", moves: ["e4", "c6"] },
  { eco: "B12", name: "Caro-Kann: Advance", moves: ["e4", "c6", "d4", "d5", "e5"] },
  { eco: "B13", name: "Caro-Kann: Exchange", moves: ["e4", "c6", "d4", "d5", "exd5", "cxd5"] },
  { eco: "B18", name: "Caro-Kann: Classical", moves: ["e4", "c6", "d4", "d5", "Nc3", "dxe4", "Nxe4", "Bf5"] },
  { eco: "B01", name: "Scandinavian Defense", moves: ["e4", "d5"] },
  { eco: "B07", name: "Pirc Defense", moves: ["e4", "d6", "d4", "Nf6", "Nc3", "g6"] },
  { eco: "B06", name: "Modern Defense", moves: ["e4", "g6"] },
  { eco: "B02", name: "Alekhine's Defense", moves: ["e4", "Nf6"] },

  // Queen's Pawn
  { eco: "D00", name: "Queen's Pawn Game", moves: ["d4", "d5"] },
  { eco: "D02", name: "London System", moves: ["d4", "d5", "Nf3", "Nf6", "Bf4"] },
  { eco: "D06", name: "Queen's Gambit", moves: ["d4", "d5", "c4"] },
  { eco: "D20", name: "Queen's Gambit Accepted", moves: ["d4", "d5", "c4", "dxc4"] },
  { eco: "D30", name: "Queen's Gambit Declined", moves: ["d4", "d5", "c4", "e6"] },
  { eco: "D35", name: "QGD: Exchange", moves: ["d4", "d5", "c4", "e6", "Nc3", "Nf6", "cxd5", "exd5"] },
  { eco: "D10", name: "Slav Defense", moves: ["d4", "d5", "c4", "c6"] },
  { eco: "D43", name: "Semi-Slav Defense", moves: ["d4", "d5", "c4", "c6", "Nf3", "Nf6", "Nc3", "e6"] },

  // Indian Defenses
  { eco: "A45", name: "Indian Defense", moves: ["d4", "Nf6"] },
  { eco: "E60", name: "King's Indian Defense", moves: ["d4", "Nf6", "c4", "g6"] },
  { eco: "E61", name: "King's Indian: Classical", moves: ["d4", "Nf6", "c4", "g6", "Nc3", "Bg7", "e4", "d6", "Nf3", "O-O"] },
  { eco: "E20", name: "Nimzo-Indian Defense", moves: ["d4", "Nf6", "c4", "e6", "Nc3", "Bb4"] },
  { eco: "E00", name: "Catalan Opening", moves: ["d4", "Nf6", "c4", "e6", "g3"] },
  { eco: "E06", name: "Catalan: Closed", moves: ["d4", "Nf6", "c4", "e6", "g3", "d5", "Bg2", "Be7", "Nf3", "O-O"] },
  { eco: "A80", name: "Dutch Defense", moves: ["d4", "f5"] },
  { eco: "A57", name: "Benko Gambit", moves: ["d4", "Nf6", "c4", "c5", "d5", "b5"] },
  { eco: "A60", name: "Modern Benoni", moves: ["d4", "Nf6", "c4", "c5", "d5", "e6"] },
  { eco: "E12", name: "Queen's Indian Defense", moves: ["d4", "Nf6", "c4", "e6", "Nf3", "b6"] },
  { eco: "E11", name: "Bogo-Indian Defense", moves: ["d4", "Nf6", "c4", "e6", "Nf3", "Bb4+"] },
  { eco: "A40", name: "Queen's Pawn: English Defense", moves: ["d4", "e6", "c4", "b6"] },

  // Flank Openings
  { eco: "A10", name: "English Opening", moves: ["c4"] },
  { eco: "A20", name: "English: King's English", moves: ["c4", "e5"] },
  { eco: "A30", name: "English: Symmetrical", moves: ["c4", "c5"] },
  { eco: "A04", name: "Réti Opening", moves: ["Nf3"] },
  { eco: "A07", name: "King's Indian Attack", moves: ["Nf3", "d5", "g3"] },
  { eco: "B00", name: "Nimzowitsch Defense", moves: ["e4", "Nc6"] },
  { eco: "A02", name: "Bird's Opening", moves: ["f4"] },
];

/** Build a prefix tree (trie) for fast O(depth) book lookup. */
interface BookNode {
  opening?: OpeningInfo;
  next: Map<string, BookNode>;
}

const root: BookNode = { next: new Map() };

function insertOpening(op: OpeningInfo) {
  let curr = root;
  for (const move of op.moves) {
    let nextNode = curr.next.get(move);
    if (!nextNode) {
      nextNode = { next: new Map() };
      curr.next.set(move, nextNode);
    }
    curr = nextNode;
  }
  curr.opening = op;
}

for (const op of OPENINGS) {
  insertOpening(op);
}

/**
 * Given a sequence of SAN moves from the starting position,
 * returns whether the move at index `moveIndex` is still in book theory.
 */
export function isBookMove(moves: string[], moveIndex: number): boolean {
  if (moveIndex < 0 || moveIndex >= moves.length) return false;
  let curr: BookNode | undefined = root;
  for (let i = 0; i <= moveIndex; i++) {
    curr = curr.next.get(moves[i]);
    if (!curr) return false;
  }
  return true;
}

/**
 * Identifies the deepest matching opening name from a move sequence.
 */
export function identifyOpening(moves: string[]): OpeningInfo | null {
  let curr: BookNode | undefined = root;
  let lastFound: OpeningInfo | null = null;
  for (const move of moves) {
    curr = curr?.next.get(move);
    if (!curr) break;
    if (curr.opening) lastFound = curr.opening;
  }
  return lastFound;
}
