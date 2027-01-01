import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as wave from "../src/wave.ts";
import * as sea from "../src/sea.ts";
import * as board from "../src/board-physics.ts";
import { seaHeightGlsl } from "../src/render/wave-glsl.ts";

test("board physics has one implementation shared by wave.ts and the live scene", async () => {
  assert.equal(wave.initialBoardState, board.initialBoardState);
  assert.equal(wave.stepBoard, board.stepBoard);
  assert.deepEqual(wave.BOARD_DIMS, board.BOARD_DIMS);

  const waveSource = await readFile("src/wave.ts", "utf8");
  assert.doesNotMatch(waveSource, /export function stepBoard/);
  assert.doesNotMatch(waveSource, /heaveAcc|pitchAcc|rollAcc/);
  assert.match(waveSource, /from "\.\/board-physics\.ts"/);

  const sceneSource = await readFile("src/scene.ts", "utf8");
  assert.match(sceneSource, /from "\.\/board-physics\.ts"/);
  assert.match(sceneSource, /import \{ seaHeight \} from "\.\/sea\.ts"/);
  assert.doesNotMatch(sceneSource, /import \{\s*seaHeight,\s*stepBoard/);
  assert.match(sceneSource, /stepBoard\([\s\S]*?BOARD_DIMS,\s*boardMode/);
  assert.match(sceneSource, /const boardMode = view \? view\.mode : "LINEUP";/);
});

test("sea.ts is a live compatibility layer for SEA_HEAVE_TERMS, not a second sea model", async () => {
  assert.equal(sea.seaHeight, wave.seaHeight);
  assert.equal(sea.SEA_HEAVE_TERMS, wave.SEA_HEAVE_TERMS);
  assert.equal(sea.gerstnerGlsl, seaHeightGlsl);

  const seaSource = await readFile("src/sea.ts", "utf8");
  assert.doesNotMatch(seaSource, /GERSTNER_WAVES|GerstnerWave|float gerstner\(/);
  assert.match(seaSource, /SEA_HEAVE_TERMS/);
  assert.match(seaSource, /from "\.\/wave\.ts"/);
});
