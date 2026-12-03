# Fly Chess アーキテクチャ設計書

本ドキュメントは、Fly Shogi (`nyoki-mtl/fly-shogi`) の MaleCNS スパイキング神経回路基盤をチェス向けに適合させ、Chess_review (`tennten266-max/Chess_review`) の UI/UX および Stockfish 19 Lite 教師システムと統合するためのアーキテクチャ設計を定義します。

---

## 1. システム全体構成

```mermaid
flowchart LR
    subgraph UI["web-app (Next.js 16 + React 19) — 対局画面"]
        Brain["左: BrainCanvas / BrainDetails (記録スパイクのみ描画)"]
        Board["右: Board.tsx (Chess_review 盤面) + 再対局 / 投了"]
        Game["lib/game/game.ts (白黒ランダム割当・合法手・終局判定)"]
    end

    subgraph Backend["scripts/serve_demo.py (Stockfish 不使用)"]
        HTTP["GET /api/info · GET /api/atlas · POST /api/think"]
    end

    subgraph RustCore["Rust スパイキング神経回路エンジン (src/)"]
        LIF["src/lif.rs (MaleCNS CSR + AVX2 LIF 40ms/0.1ms)"]
        Enc["src/encoding.rs (チェス局面 919次元カテゴリカル符号化)"]
        Moves["src/moves.rs (1,880 コンパクトチェス合法手ラベル)"]
        Plasticity["src/plasticity.rs (KC/MBON 回路 & 構造化コード)"]
        Dopamine["src/dopamine.rs (非負ドーパミン局所学習則)"]
    end

    subgraph Tools["CLI 学習ツール (対局とは別プロセス)"]
        SF["Stockfish 19 Lite: prepare_teacher.mjs / match_stockfish.mjs"]
        Train["train_lbfgs.py / train.py / evaluate.py"]
    end

    UI <-->|"Next.js rewrite /api/fly/* -> 127.0.0.1:8765"| Backend
    Backend <-->|"永続 JSONL IPC (stdin/stdout)"| RustCore
    Tools -->|"学習済み circuit JSON"| RustCore
```

### 役割の厳格な分離
1. **Stockfish 19 Lite**: 教師データ生成 (`scripts/prepare_teacher.mjs`)、学習、評価ベンチマーク (`scripts/match_stockfish.mjs`) の CLI でのみ使用。対局画面と対局バックエンドには含まれず、**Fly Chess の手番選択や画面表示には一切使用しない。**
2. **MaleCNS スパイキング神経回路**: チェス局面をエンコードして KC へスパイク刺激を与え、40 ms の LIF シミュレーションを実行し、MBON へのシナプス駆動から合法手スコアを算出する。
3. **チェスルール層**: Rust 側は `shakmaty`、UI 側は `chess.js`、Python 側は `python-chess` で独立管理し、神経モデル出力を必ず合法手集合でマスクする。

---

## 2. チェス用入力表現 (`src/encoding.rs`)

将棋（9x9、持ち駒あり、成りあり、2,326 次元）からチェス（8x8、持ち駒なし、キャスリング・アンパッサン・50手ルールあり）へ適合させた**手番相対（turn-relative）**特徴量を採用します。

黒番のときは盤面を上下反転（`rank -> 7 - rank`、ファイル `a..h` は保持）することで、自駒のポーンが常にランク増加方向へ進み、キングサイド（g列）・クイーンサイド（c列）のキャスリング位置も対称に保たれます。

### カテゴリカル入力 (`CATEGORICAL_DIM = 919`)
| 範囲 | 次元数 | 内容 |
|---|---:|---|
| `0..768` | 768 | 64 マス × 12 カテゴリ（自駒 P,N,B,R,Q,K + 敵駒 P,N,B,R,Q,K） |
| `768..772` | 4 | キャスリング権（手番相対：自K側, 自Q側, 敵K側, 敵Q側） |
| `772..780` | 8 | アンパッサン対象ファイル（a〜h の one-hot、なしは全て 0） |
| `780..782` | 2 | 手番カラー（白番 `[1,0]` / 黒番 `[0,1]`） |
| `782..790` | 8 | ハーフムーブクロック温度計符号（≥10, 20, 30, 40, 50, 60, 75, 90） |
| `790..791` | 1 | チェック状態（自玉が王手されているか） |
| `791..855` | 64 | 直前の着手の移動元マス（手番相対 one-hot、情報なしは全 0） |
| `855..919` | 64 | 直前の着手の移動先マス（手番相対 one-hot、情報なしは全 0） |

- 初期局面での活性ビット数は **37 ビット**（32 駒 + 4 キャスリング権 + 1 手番）であり、Fly Shogi 初期局面の 40 ビットとほぼ同一のため、Fly Shogi の KC 刺激パラメータ（`kc_replicas = 8`, `rate_hz = 450.0 / kc_replicas`）をそのまま維持できます。
- コンパクト入力 `DIM = 471`（`64*7 + 4 + 8 + 2 + 8 + 1`）も互換インターフェースとして実装します。

---

## 3. チェス用出力表現・行動空間 (`src/moves.rs`, `src/plasticity.rs`)

### コンパクト行動ラベル空間 (`NUM_MOVE_LABELS = 1880`)
手番相対座標（黒番は上下反転）で幾何学的に可能なすべてのチェス指し手を列挙します：
1. **通常手（クイーン直線8方向 + ナイト跳躍8方向）**: 8×8 盤面上で幾何学的に到達可能な `(from_sq, to_sq)` ペア全 **1,792** 通り（キャスリング `e1g1`/`e1c1`、アンパッサン、通常の捕獲をすべて包含）。
2. **プロモーション手**: ランク 7 (`r=6`) からランク 8 (`r=7`) への前進・斜め捕獲 22 ペア × 4 昇格駒種（`q`, `r`, `b`, `n`）= **88** 通り。
- 合計 **1,880 ラベル**（Fly Shogi の 1,496 ラベルと同規模）。すべての合法手は UCI 文字列と一対一対応し、`shakmaty::Move` から決定論的に相互変換できます。

### 構造化出力コード (`Circuit::code(label, group)`)
Fly Shogi の構造化 Rademacher コード (`±1.0`, `97 MBON × 4 time_bins = 388` 次元) をチェス属性へ適合させます：
- `group % 4 == 0`: 移動先マス `to_sq` (`0..64`)
- `group % 4 == 1`: 移動元マス `from_sq` (`64..128`)
- `group % 4 == 2`: 移動方向クラス（16方向）＋昇格フラグ＋キャスリングフラグ (`128..256`)
- `group % 4 == 3`: 指し手固有 ID (`256 + label`)

推論時は `activity(g, counts)` から 1,880 次元ロジットを算出し、`shakmaty` が生成した合法手集合のみでマスクして `argmax`（学習時は温度 `0.02` + 10% 一様探索）を選択します。非合法手が選択されることは構造上あり得ません。

---

## 4. 教師モデル：Stockfish 19 Lite & 確率分布変換

- **エンジン**: `stockfish@19.0.1` (`nmrugg/stockfish.js`) の `stockfish-19-lite-single.js` + `.wasm`。
- **探索設定（変更可能）**: `depth`（既定 12）、`multiPv`（既定 5）、`temperatureCp`（既定 100.0 cp）、`tailPenaltyCp`（既定 250.0 cp）。
- **Mate と Centipawn の分離処理**:
  - 通常評価 (`type === "cp"`): `s_eff = clamp(cp, -1500, 1500)`
  - メイト評価 (`type === "mate"`):
    - 勝ちメイト (`m > 0`): `s_eff = +3000 - min(m, 50) * 20`
    - 負けメイト (`m <= 0`): `s_eff = -3000 + min(|m|, 50) * 20`
- **教師確率分布の構築**:
  - MultiPV 候補手 $k \in \{1..K\}$ に対し $z_k = s_{\mathrm{eff}}(m_k) / T_{\mathrm{cp}}$。
  - MultiPV 外の残余合法手には $z_{\mathrm{tail}} = (\min_k s_{\mathrm{eff}}(m_k) - \Delta_{\mathrm{tail}}) / T_{\mathrm{cp}}$ を割り当て、全合法手に対して数値安定な Softmax で正規化し $\sum_{m \in \mathcal{L}} p_{\mathrm{teacher}}(m) = 1$ を保証します。
- **Train / Validation 分離**: 局面生成時に対局単位 (`game_id`) で `train` / `validation` を分離し、同一対局由来の局面が混在しないことを検証します。

---

## 5. 学習方式と評価指標

### A. L-BFGS-B による最適化 (`mbon-input-v1`)
1. `cache-activity`: 全回路シミュレーションで前シナプス発火数 (`spikes.bin`) をキャッシュ。
2. `synapse-objective`: 固定発火近似下で合法手 Cross-Entropy 損失と解析勾配を計算（`train_lbfgs.py` の `scipy.optimize.minimize(..., method="L-BFGS-B")` で `[0.05, 3.0]` に制約最適化）。
3. 検証データで最良モデル `best.json` を選定し、全回路シミュレーション (`evaluate-circuit`) で再検証。

### B. ドーパミン局所学習 (`kc-mbon-v2`)
1. `train-dopamine` (`policy-reward` モード): 神経回路の Softmax 出力（温度 0.02 + 10% 一様探索）から行動をサンプリング（`reward_trials = 64`）。
2. Stockfish 教師分布が該当手に割り当てた確率をスカラー外部報酬とし、予測ベースラインとの差分から非負の early/late ドーパミンパルスを生成。
3. DAN→MBON 接続プロキシと局所 eligibility trace / 局所競合により KC→MBON 結合重みのみを更新。

### C. 定量評価指標 (`evaluate-circuit` / `scripts/evaluate.py`)
- 教師最善手一致率 (Top-1 Accuracy / tie-aware)
- Top-3 / Top-5 一致率
- 教師分布との KL Divergence ($D_{\mathrm{KL}}(p_{\mathrm{teacher}} \| p_{\mathrm{fly}})$)
- Cross-Entropy Loss（最善手・分布両方）
- 平均教師順位 (Mean Teacher Rank)
- 平均推論時間 (ms / position)
- Stockfish に対する対局勝率・Elo 推定（`scripts/match_stockfish.mjs`）

---

## 6. モデル・データ管理と通信方式

- **モデル JSON 形式**: Fly Shogi の `Circuit` JSON (`version`, `kc`, `sources`, `mbon`, `edges`, `pres`, `groups`, `gains`, `samples`, `updates`, `code_seed`, `steps`, `time_bins`, `categorical_input`, `kc_input`, `kc_replicas`, `structured_code`) を完全継承し、任意メタデータ（`chess_encoding_version`, `dataset`）を追加。
- **UI ↔ バックエンド通信**（対局に必要な 3 つのみ）:
  - `POST /api/fly/think`: `{fen, last_move, seed, request_id}` を受け、MaleCNS 回路のみで次の一手を返す。応答には `request_id` のエコー、着手と同じ順位の MBON 読み出し候補、`decision_basis`（`snn_argmax` / `tie_break_lowest_label` / `only_legal_move`）、atlas 順の時間ビン別スパイク数 `brain_activity`、ビン別 KC/MBON/DAN 発火数、MBON 発火数と MBON 駆動ベクトル（デコーダ入力）、シナプスゲイン統計を含む。
  - `GET /api/fly/atlas`: soma 座標アトラス（`kc` / `mbon` / `dan` / `other` グループ付き）。
  - `GET /api/fly/info`: コネクトーム・モデル情報。
- **非同期競合の防止**: UI は着手要求ごとに `request_id = "{gameId}:{ply}"` を付け、`AbortController` で中断できるようにする。再対局・投了時は要求を中断し再生タイマーを破棄、応答の `request_id` が現在の要求と一致しない場合は破棄する。
- **非合法手の扱い**: Rust 側は合法手のラベルだけを採点するため、SNN の出力は構造上必ず合法手になる。UI 側でも `chess.js` で再検証し、万一適用できない場合は着手せずエラーとして表示する（別エンジンの手に置き換えることはしない）。
- 学習・教師データ生成・比較は CLI（`train_lbfgs.py`, `train.py`, `evaluate.py`, `fly-chess-demo` の `compare` アクション）で行う。
