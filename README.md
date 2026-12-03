# Fly Chess

ショウジョウバエの脳神経接続データ **MaleCNS** を利用したスパイキングニューラルネットワーク（SNN）によるチェス AI です。

## 開発の背景

本プロジェクトは [nyoki-mtl/fly-shogi](https://github.com/nyoki-mtl/fly-shogi) を clone し、そのソースコードをベースにチェス向けに改変・拡張した派生プロジェクトです。

Fly Shogi が実装した MaleCNS の神経接続グラフ、Leaky Integrate-and-Fire（LIF）発火シミュレーション、キノコ体（Mushroom Body: KC → MBON）の回路構造、L-BFGS-B 最適化、ドーパミン可塑性を模した局所学習、および神経活動の可視化を継承し、チェスのルール・行動空間・盤面特徴量へ適合させました。

## UI の出典

チェス盤の見た目と操作性（ドラッグ＆ドロップ／クリック移動、合法手ハイライト、選択マス・直前手・チェック表示、プロモーションピッカー、座標表示、駒画像、効果音）は、作者自身のリポジトリ [tennten266-max/Chess_review](https://github.com/tennten266-max/Chess_review) の盤面コンポーネントを移植しています。

Chess_review の解析アプリとしての機能（PGN 読込・出力、評価値、最善手・推奨手、Stockfish 解析画面、棋譜解析）は引き継いでいません。画面構成・配色は Fly Shogi を参考にした Fly Chess 独自の対局画面です。

## 教師モデル

教師モデルには **Stockfish 19 Lite**（`stockfish@19.0.1`, [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) の `stockfish-19-lite-single.wasm`）を採用しています。

- **役割の厳格な分離**: Stockfish 19 Lite は「教師データの生成」「学習」「定量評価・ベンチマーク」の CLI ツールでのみ使用します。対局画面（`web-app/`）と対局用バックエンド（`scripts/serve_demo.py`, `fly-chess-demo`）は Stockfish に一切依存せず、**Fly Chess の着手は MaleCNS 神経回路の出力だけで決まります**。対局中に評価値・推奨手は表示しません。
- Stockfish パッケージはリポジトリ直下の `package.json`（学習ツール用）にのみ含まれ、`web-app/package.json` には含まれません。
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

# 2. 対局 UI の依存関係（Stockfish は含まない）
npm --prefix web-app ci

# 3. 学習ツールの依存関係（Stockfish 19 Lite, chess.js：教師データ生成・ベンチマーク用）
npm ci

# 4A. 公式 MaleCNS v1.0 データを使う場合（約 1.11 GB）
uv run python scripts/download_data.py
uv run python scripts/prepare_graph.py
uv run python scripts/prepare_circuit.py --method lbfgs --output work_dir/circuit
uv run python scripts/prepare_circuit.py --method dopamine --output work_dir/dopamine-circuit

# 4B. 軽量ローカル検証用の合成コネクトーム（synthetic-mb-dev）を使う場合
uv run python scripts/prepare_dev_connectome.py
```

## 起動と対局方法

2 つのプロセスを起動します：

```sh
# ターミナル 1: Fly Chess SNN バックエンド（ポート 8765）
# 初回は best.json 等のシードモデルから work_dir/online-learning/fly_chess_model.json を生成し、
# 2 回目以降の起動ではオンライン学習済みの fly_chess_model.json を自動で読み込みます。
uv run python scripts/serve_demo.py

# ターミナル 2: 対局画面（ポート 3000）
npm --prefix web-app run dev
```

ブラウザで `http://localhost:3000` を開くと、すぐに **人間 vs Fly Chess（SNN）** の対局が始まります。

- **画面構成**: 左半分が「はえの脳」（神経活動）、右半分がチェス盤です。画面幅が狭い場合は 脳マップ → 盤 → 神経活動の詳細 の順に縦に並びます。
- **先手・後手**: 対局開始時に 50% の確率で白黒をランダムに割り当てます。人間が黒番のときは、Fly Chess が白番として最初に着手します。
- **操作ボタン**: `再対局`（進行中でも押せます。進行中の推論は破棄し、白黒を再抽選して新しい対局を始めます）と `投了`（人間の負けとして終了）の 2 つだけです。
- **終局判定**: チェックメイト、ステイルメイト、3 回同一局面、駒不足、50 手ルール、投了を判定し、終局後は盤を操作できません。

### 神経活動の表示（左側）

表示するのは、Fly Chess が着手を決めるために実際に実行した LIF シミュレーションの記録だけです。

1. 人間が着手すると、バックエンドの SNN が推論します。結果が届くまでの間は「SNN シミュレーション実行中… 経過 ms」とだけ表示し、発光アニメーションは出しません。
2. 結果が届くと、記録されたスパイク数を **時間ビン（10 ms × 4）ごとに** 脳マップ上で再生します（補間や装飾的な点滅はありません）。再生が終わってから、その推論で選ばれた手が盤上に指されます。
3. その後は、観測窓全体の発火数の合計を表示し続けます。

詳細パネルには、ビン別の KC / MBON / DAN 発火数、発火ニューロン数、入力特徴数、MBON 駆動（デコーダの入力）、MBON 読み出しの候補手と確率、どのように手が決まったか（`snn_argmax` か、全合法手が同点のときの `tie_break_lowest_label` か）、学習方式と変化したシナプス数、およびオンライン学習の状態（累計対局数・累計 Fly 着手数・累計学習更新回数・今回変更された KC→MBON シナプス数・読み込み中モデル・保存状態）を表示します。

### 対局中のオンライン学習と永続保存

Fly Chess が 1 手着手するたびに、着手完了直後にドーパミン信号イベントが 1 回発生し、DAN 刺激シミュレーション（黄色い光の伝播表示）と同時に **KC → MBON シナプスゲインのみ** を局所可塑性則で更新します。終局時には勝敗報酬（win = +1 / loss = -1 / draw = 0）を割引率 γ で対局中の Fly 着手に遡及反映し、モデルを原子的書き込み（一時ファイル → `fsync` → 読み込み検証 → バックアップ作成 → 置換）で永続保存します。

- **保存先**: `work_dir/online-learning/fly_chess_model.json`（バックアップ: `fly_chess_model.backup.json`、学習ログ: `learning_log.jsonl`）
- **シードモデル保護**: `work_dir/lbfgs-training/best.json` や `final.json` は一切上書きしません。
- **破損時復旧**: 起動時に `fly_chess_model.json` が破損していた場合は `fly_chess_model.backup.json` から自動復旧し、UI 上に通知します。

バックエンドに接続できない場合は、その旨のエラーを表示し、代わりのアニメーションは表示しません。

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
npm --prefix web-app run check   # typecheck + lint + unit tests + build
```

`tests/test_fly_chess.py` は SNN 側を UI と独立に検証します（着手 = MBON 読み出し首位、ビン別発火数と合計の一致、atlas 上の描画データと KC/MBON/DAN 発火数の一致、同一入力での決定性、局面による活動の違い、HTTP 往復、対局経路に Stockfish 参照がないこと）。`web-app/tests/unit/` は対局ロジック、テレメトリ検証、UI に解析機能・エンジン呼び出しが残っていないことを検証します。

## ライセンス

- 本プロジェクトのソースコードは [GPL-3.0-only](LICENSE) でライセンスされています（元の著作権表示は [NOTICE](NOTICE) を参照）。
- MaleCNS v1.0 データは [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)（FlyEM / HHMI Janelia 等）です。
- Stockfish 19 Lite (`nmrugg/stockfish.js`) は GPL-3.0 です（学習ツールのみで使用）。
- 駒画像は GPL-3.0-only 互換の `cburnett`（GPLv2+）のみを同梱しています。詳細は [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) を参照してください。
