# Fly Chess

ショウジョウバエの脳神経接続データ **MaleCNS** を利用したスパイキングニューラルネットワーク（SNN）によるチェス AI です。

## 開発の背景

本プロジェクトは [nyoki-mtl/fly-shogi](https://github.com/nyoki-mtl/fly-shogi) を clone し、そのソースコードをベースにチェス向けに改変・拡張した派生プロジェクトです。

Fly Shogi が実装した MaleCNS の神経接続グラフ、Leaky Integrate-and-Fire（LIF）発火シミュレーション、キノコ体（Mushroom Body: KC → MBON）の回路構造、L-BFGS-B 最適化、ドーパミン可塑性を模した局所学習、および神経活動の可視化を継承し、チェスのルール・行動空間・盤面特徴量へ適合させました。

## UI の出典

盤面 UI・駒の操作性・画面構成・チェス関連ユーティリティは、作者自身の開発リポジトリ [tennten266-max/Chess_review](https://github.com/tennten266-max/Chess_review) のソースコードを移植・再現しています。

- ドラッグ＆ドロップおよびクリックによる駒移動、合法手ハイライト、選択マス・直前手・チェック表示、プロモーションピッカー、座標表示、盤面テーマ、効果音、PGN 読込/出力、分岐手順付き棋譜、EvalBar / EvalGraph などの操作性を維持しています。
- Fly Chess 特有の 5 モードと神経活動可視化は、`Chess_review` のサイドパネルに統合しています。

## 教師モデル

教師モデルには **Stockfish 19 Lite**（`stockfish@19.0.1`, [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) の `stockfish-19-lite-single.wasm`）を採用しています。

- **役割の厳格な分離**: Stockfish 19 Lite は「教師データの生成」「教師解析モード」「対局時の事後的な外部報酬（External Reward）計算」「定量評価」にのみ使用します。**Fly Chess の手番選択（意思決定）には Stockfish を一切使用しません。**
- MultiPV 候補手の評価値（Mate と Centipawn を厳密に分離処理）から温度付き Softmax で全合法手上の正規化教師確率分布を構築します。

## アーキテクチャ

詳細は [docs/architecture.md](docs/architecture.md) を参照してください。

- **MaleCNS & Spiking Neural Network (`src/lif.rs`)**: MaleCNS v1.0（166,700 ニューロン、25,582,938 エッジ、124,177,617 シナプス接触）を CSR 形式（`FLYCSR01`）で読み込み、0.1 ms 刻み・40 ms の AVX2 対応 LIF シミュレーションを実行します。
- **チェス入力エンコーダ (`src/encoding.rs`)**: 手番相対（黒番は上下反転）の 919 次元カテゴリカル表現（64 マス × 12 駒カテゴリ、キャスリング権 4bit、アンパッサン対象列 8bit、手番 2bit、ハーフムーブクロック 8bit、チェック 1bit、直前着手 128bit）。
- **チェス行動空間 (`src/moves.rs`, `src/plasticity.rs`)**: 手番相対 1,880 コンパクト合法手ラベル（クイーン直線・ナイト跳躍・キャスリング・アンパッサン・4種プロモーションを完全網羅）。`shakmaty` / `chess.js` の独立したチェスルール層で合法手マスクを適用します。
- **Mushroom Body (KC → MBON) & 2 種類の学習方式**:
  1. **L-BFGS-B 最適化 (`scripts/train_lbfgs.py`, `src/bin/synapse-objective.rs`)**: 全回路の前シナプス発火をキャッシュし、MBON 入力シナプスゲイン `[0.05, 3.0]` を解析勾配付き L-BFGS-B で最適化。
  2. **ドーパミン局所学習 (`scripts/train.py`, `src/bin/train-dopamine.rs`, `src/dopamine.rs`)**: 行動サンプリングに対する Stockfish 教師確率をスカラー外部報酬とし、DAN→MBON ターゲティングプロキシと局所 eligibility trace で KC→MBON シナプスを更新。

## セットアップ

必要な環境: **Rust (`cargo`)**, **uv (Python 3.13)**, **Node.js 22 以降**

```sh
# 1. Python 依存関係の同期
uv sync

# 2. Web UI 依存関係のインストール（Stockfish 19 Lite WASM も自動コピー）
npm --prefix web-app ci

# 3A. 公式 MaleCNS v1.0 データを使う場合（約 1.11 GB）
uv run python scripts/download_data.py
uv run python scripts/prepare_graph.py
uv run python scripts/prepare_circuit.py --method lbfgs --output work_dir/circuit
uv run python scripts/prepare_circuit.py --method dopamine --output work_dir/dopamine-circuit

# 3B. 軽量ローカル検証用の合成コネクトーム（synthetic-mb-dev）を使う場合
uv run python scripts/prepare_dev_connectome.py
```

## 起動と対局方法

2 つのプロセスを起動します：

```sh
# ターミナル 1: Fly Chess MaleCNS バックエンド（ポート 8765）
uv run python scripts/serve_demo.py --model work_dir/lbfgs-training/best.json

# ターミナル 2: Chess_review ベース Web UI（ポート 3000）
npm --prefix web-app run dev
```

ブラウザで `http://localhost:3000` を開くと、右パネルの **Fly Chess（脳AI）** タブから以下の 5 モードを利用できます：

1. **対局（Fly Chess 対局）**: 人間 vs 学習済み Fly Chess。Stockfish を使わず MaleCNS 神経回路のみで着手し、事後的に Stockfish 19 Lite で算出した External Reward を蜜（Nectar）アニメーションで表示します。
2. **SF教師（Stockfish 教師モード）**: Stockfish 19 Lite の MultiPV 解析結果と、設定可能な深度・MultiPV 数・温度パラメータによる Softmax 教師確率を確認できます。
3. **学習（学習モード）**: 教師データ生成・L-BFGS-B 学習・ドーパミン学習を UI から実行・監視できます。
4. **神経観察（神経活動観察モード）**: MaleCNS の KC / MBON 発火数を 3D 投影キャンバスとメトリクス（発火ニューロン数、KC/MBON 発火、シナプス駆動、候補手スコア）で観察できます。
5. **前後比較（学習前後の比較モード）**: 未学習モデル（`gain=1.0`）と学習済みモデルを同一局面で並列実行して比較できます。

既存の `Chess_review` タブ（`Overview` / `Review` / `Analysis`、PGN 読込・出力、分岐手順、設定）もすべてそのまま動作します。

## 学習・評価コマンド

```sh
# 1. 対局単位で Train / Validation を分離した局面 JSONL の生成
node scripts/generate_positions.mjs

# 2. Stockfish 19 Lite による教師データ生成（depth / multipv / temperature 変更可能）
node scripts/prepare_teacher.mjs --positions tests/positions_chess.jsonl --output work_dir/teacher --depth 8 --multipv 5 --temperature 100

# 3A. L-BFGS-B 最適化
uv run python scripts/train_lbfgs.py --teacher-data work_dir/teacher --output work_dir/lbfgs-training --maxiter 20

# 3B. ドーパミン局所学習
uv run python scripts/train.py --teacher-data work_dir/teacher --output work_dir/dopamine-training --epochs 3 --eta 0.3

# 4. 学習済みモデルの検証評価（Top-1/3/5, KL Divergence, Cross-Entropy, 推論時間）
uv run python scripts/evaluate.py --model work_dir/lbfgs-training/best.json --teacher-data work_dir/teacher --output work_dir/eval.json

# 5. Stockfish 19 Lite との実対局ベンチマーク
node scripts/match_stockfish.mjs --model work_dir/lbfgs-training/best.json --games 4 --sf-skill 0 --sf-depth 2
```

## 実測した学習性能（ローカル検証: `synthetic-mb-dev` + Stockfish 19 Lite depth 8）

対局単位で分離した 99 局面（Train 75 局面 / 4 対局、Validation 24 局面 / 2 対局）での実測値：

| モデル | Validation Top-1 | Validation Top-3 | Validation Top-5 | KL Divergence | Cross-Entropy | 平均推論時間 |
|---|---:|---:|---:|---:|---:|---:|
| 未学習ベースライン (`gain=1.0`) | 3.49% | 4.17% | 4.17% | 1.2708 | 3.5086 | 6.46 ms |
| L-BFGS-B 学習済み (`best.json`, 12,709 edges) | **25.00%** | **33.33%** | **37.50%** | 1.5184 | **3.4028** | 6.28 ms |
| ドーパミン学習済み (`final.json`, 3 epochs) | 0.00% | **8.33%** | **25.00%** | **1.2588** | **3.4801** | 5.61 ms |

※ 本実験は `synthetic-mb-dev`（1,472 ニューロン）かつ小規模 75 局面での検証結果です。大規模データと公式 MaleCNS v1.0（166,700 ニューロン）での本格学習は `download_data.py` → `prepare_graph.py` 経由で同一パイプラインを実行できます。

## テスト

```sh
cargo test --offline
uv run python -m unittest tests/test_fly_chess.py -v
node --test tests/test_teacher_chess.mjs tests/brain_timing.test.cjs
npm --prefix web-app run typecheck
npm --prefix web-app run test
npm --prefix web-app run build
```

## ライセンス

- 本プロジェクトのソースコードは [GPL-3.0-only](LICENSE) でライセンスされています（元の著作権表示は [NOTICE](NOTICE) を参照）。
- MaleCNS v1.0 データは [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（FlyEM / HHMI Janelia 等）です。
- Stockfish 19 Lite (`nmrugg/stockfish.js`) は GPL-3.0 です。
- 駒画像は GPL-3.0-only 互換の `cburnett`・`merida`（GPLv2+）のみを同梱し、`Chess_review` に含まれていた CC BY-NC-SA 4.0 の `staunty`・`maestro` は非商用条項との非互換を避けるため除外しています。詳細は [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) を参照してください。
