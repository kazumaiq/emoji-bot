import webpFactory from "@jsquash/webp/codec/enc/webp_enc.js";
import { defaultOptions } from "@jsquash/webp/meta.js";
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { BotStorage } from "../src/storage.ts";
import { BotEngine } from "../src/bot_engine.ts";
import { checkWebm, ordered, source } from "../src/pack_media.ts";
import { processNextJobStep } from "../src/jobs.ts";
import { renderSvg } from "../src/svg.ts";
import { inspectImageHeader, registerDefaultCodecs, makeSticker } from "../src/image_engine.ts";

// Three red frames, VP9, 100×100, 30 FPS, generated locally with FFmpeg.
const video = Buffer.from("GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIkEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggIO7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjEuNy4xMDNXQYxMYXZmNjEuNy4xMDNEiYhAWQAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIb4oPJTUjTe2cgQAitZyDdW5kiIEAhoVWX1ZQOYOBASPjg4QB/KBV4JCwgWS6gWSagQJVsIRVuYEBElTDZ0B/c3OfY8CAZ8iZRaOHRU5DT0RFUkSHjExhdmY2MS43LjEwM3Nz2mPAi2PFiG+KDyU1I03tZ8ilRaOHRU5DT0RFUkSHmExhdmM2MS4xOS4xMDEgbGlidnB4LXZwOWfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDAuMTAwMDAwMDAwAB9DtnXh54EAo7CBAACAgkmDQgAGMAY2ADgkHBhKAAAwYAAAE7//+HMQAAj////3FNv////+rHWRG7CjlIEAIQCGAECSnABQAAADIAAAWgSAo5SBAEMAhgBAkpwATuAAAyAAAFoEgBxTu2uRu4+zgQC3iveBAfGCAajwgQM=", "base64");
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="red"/></svg>');
const load = path => readFileSync(new URL(import.meta.resolve(path)));
const wasm = new WebAssembly.Module(load("@resvg/resvg-wasm/index_bg.wasm"));
const encoder = await webpFactory({ wasmBinary: load("@jsquash/webp/codec/enc/webp_enc.wasm") });
registerDefaultCodecs({
  decodeSvg: bytes => renderSvg(bytes, wasm),
  encodeWebp: async image => encoder.encode(image.data, image.width, image.height, {
    ...defaultOptions, lossless: 1,
  }),
});

test("WebM checks and legacy file ids", () => {
  checkWebm(video, true);
  assert.throws(() => checkWebm(video, false), /512/);
  assert.throws(() => checkWebm(video.subarray(0, 30), true));
  assert.throws(() => checkWebm(new Uint8Array(262145), true), /256/);
  assert.deepEqual(ordered(["a", "b"]), ["a", "b"]);
});

test("SVG is rendered with transparency and fits a 512px sticker", async () => {
  const image = await renderSvg(svg, wasm);
  assert.equal(image.data[3], 0);
  assert.equal(image.data[(256 * 512 + 256) * 4 + 3], 255);
  const sticker = await makeSticker(svg);
  assert.equal(inspectImageHeader(sticker.data).width, 512);
});

test("forwarded groups and SVG become one ordered mixed pack with one tap", async () => {
  const db = new DatabaseSync(":memory:");
  const storage = new BotStorage({
    exec(query, ...args) {
      if (query.includes("CREATE TABLE")) return db.exec(query);
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  });
  storage.setMeta("req_channels_enabled", "0");
  const messages = [], uploads = [], sets = [];
  const tg = {
    sendMessage(params) { messages.push(params); return { message_id: messages.length }; },
    answerCallbackQuery() {}, editMessageText() {}, deleteMessage() {},
    getMe() { return { username: "fixture_bot" }; },
    downloadFile(id) { return id === "svg" ? svg : video; },
    uploadStickerFile(uid, asset, format) {
      uploads.push({ asset, format });
      return { file_id: "uploaded" + uploads.length };
    },
    createNewStickerSet(set) { sets.push(set); },
    getStickerSet() { return { stickers: uploads.map((_, i) => ({ custom_emoji_id: String(i + 1) })) }; },
  };
  const engine = new BotEngine(tg, storage, {}, "Test", async () => {});
  const chat = { id: 42, type: "private" }, from = { id: 42, first_name: "Test" };
  for (const [n, name, group] of [[10, "10_Santa.webm", "a"], [2, "2_Bass.webm", "b"], [3, "03_Test.svg", undefined]]) {
    const message = { from, chat, message_id: n, media_group_id: group,
      document: { file_id: n === 3 ? "svg" : String(n), file_name: name, mime_type: "application/octet-stream" } };
    await engine.handleUpdate({ update_id: n, message });
  }
  await engine.flushDueAlbums(Date.now() + 5000);
  assert.equal(messages.length, 1);
  const data = messages[0].replyMarkup.inline_keyboard[0][0].callback_data;
  await engine.handleUpdate({ update_id: 11, callback_query: { from, message: { chat }, id: "c", data } });
  assert.deepEqual(storage.getNextJob().queueFileIds.map(id => source(id).id), ["2", "svg", "10"]);
  for (let i = 0; i < 6 && storage.getNextJob(); i++) await processNextJobStep(tg, storage);
  assert.deepEqual(uploads.map(u => u.format), ["video", "static", "video"]);
  assert.equal(uploads[0].asset.bytes, video);
  assert.equal(inspectImageHeader(uploads[1].asset.bytes).width, 100);
  assert.deepEqual(sets[0].stickers.map(s => s.format), ["video", "static", "video"]);
  assert.deepEqual(sets[0].stickers.map(s => s.emoji_list[0]), ["🎧", "✨", "🎅"]);
  assert.equal(storage.listPacks(42, {}).length, 1);
  db.close();
});
