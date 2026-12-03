"use client";

import { useRef, useState, type DragEvent } from "react";
import { appStore, importPgnText, openImport, selectGame } from "@/lib/store/app-store";
import { useStore } from "@/lib/store/create-store";
import { gameLabel } from "@/lib/chess/pgn";
import { SAMPLE_PGN } from "@/lib/chess/sample";
import { SAMPLE_PGN_2 } from "@/lib/chess/sample2";
import { IconClose, IconUpload } from "@/components/Icons";
import styles from "./App.module.css";

export function ImportDialog() {
  const open = useStore(appStore, (s) => s.importOpen);
  const errors = useStore(appStore, (s) => s.importErrors);
  const [text, setText] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const readFiles = async (files: FileList | File[]) => {
    const texts = await Promise.all([...files].map((f) => f.text()));
    const joined = texts.join("\n\n");
    setText(joined);
    importPgnText(joined);
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files.length) void readFiles(e.dataTransfer.files);
  };

  return (
    <div className={styles.modalBackdrop} onMouseDown={() => openImport(false)}>
      <div
        className={`${styles.modal} ${dragOver ? styles.modalDrag : ""}`}
        onMouseDown={(e) => e.stopPropagation()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        role="dialog"
        aria-label="PGNを読み込む"
      >
        <div className={styles.modalHeader}>
          <h2>PGNを読み込む</h2>
          <button type="button" className="icon-btn" aria-label="閉じる" onClick={() => openImport(false)}>
            <IconClose />
          </button>
        </div>
        <p className={styles.modalHint}>
          Chess.com の「共有 → PGN」やダウンロードした .pgn をそのまま貼り付け／ドロップできます。複数棋譜にも対応しています。棋譜はこのPC内でのみ処理され、外部へ送信されません。
        </p>
        <textarea
          className={styles.pgnInput}
          data-testid="pgn-input"
          placeholder={'[Event "Live Chess"]\n[Site "Chess.com"]\n...\n\n1. e4 e5 2. Nf3 ...'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
        />
        {errors.length > 0 && (
          <div className={styles.importErrors} data-testid="import-errors">
            {errors.map((e) => (
              <div key={e.index}>
                <strong>棋譜 {e.index + 1}:</strong> {e.message}
              </div>
            ))}
          </div>
        )}
        <div className={styles.modalActions}>
          <input
            ref={fileRef}
            type="file"
            accept=".pgn,.txt,application/x-chess-pgn,text/plain"
            multiple
            hidden
            data-testid="pgn-file"
            onChange={(e) => e.target.files && void readFiles(e.target.files)}
          />
          <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
            <IconUpload size={18} /> ファイルを選択
          </button>
          <button type="button" className="btn" onClick={() => setText(SAMPLE_PGN)}>
            サンプル1 (Morphy)
          </button>
          <button type="button" className="btn" onClick={() => setText(SAMPLE_PGN_2)}>
            サンプル2 (Live)
          </button>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="btn btn-primary"
            data-testid="pgn-load"
            disabled={!text.trim()}
            onClick={() => importPgnText(text)}
          >
            読み込む
          </button>
        </div>
      </div>
    </div>
  );
}

export function GameSelector() {
  const games = useStore(appStore, (s) => s.games);
  const index = useStore(appStore, (s) => s.gameIndex);
  if (games.length <= 1) return null;
  return (
    <select
      className={styles.gameSelect}
      value={index}
      onChange={(e) => selectGame(Number(e.target.value))}
      aria-label="棋譜を選択"
      data-testid="game-select"
    >
      {games.map((g, i) => (
        <option key={i} value={i}>
          {i + 1}. {gameLabel(g)}
        </option>
      ))}
    </select>
  );
}
