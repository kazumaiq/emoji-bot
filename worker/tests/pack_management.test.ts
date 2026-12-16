import { TelegramClient, TelegramApiError } from "../src/telegram.ts";
import { zipSync } from "fflate";
import { unpackTgs } from "../src/tgs_zip.ts";
import { gzipSync } from "node:zlib";
import { checkTgs } from "../src/tgs.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { BotStorage } from "../src/storage.ts";
import { BotEngine } from "../src/bot_engine.ts";
import { packInput } from "../src/tags.ts";
import { processNextJobStep } from "../src/jobs.ts";

function setup(count = 3) {
  const db = new DatabaseSync(":memory:");
  const storage = new BotStorage({
    exec(query, ...args) {
      if (query.includes("CREATE TABLE")) return db.exec(query);
      const rows = db.prepare(query).all(...args);
      return { toArray: () => rows };
    },
  });
  storage.setRequiredChannelsEnabled(false);
  storage.ensureUser(42, null, "Owner");
  const pack = storage.createPackRecord({
    userId: 42, packType: "emoji", title: "Frost", shortName: "frost_by_test_bot", itemsCount: count,
  });
  const item = id => ({ file_id: id, file_unique_id: id, custom_emoji_id: id });
  const stickers = Array.from({ length: count }, (_, i) => item("old" + i));
  const messages = [];
  const tg = {
    sendMessage(params) { messages.push(params); return { message_id: messages.length }; },
    answerCallbackQuery() {}, deleteMessage() {}, editMessageText() {},
    getMe() { return { username: "test_bot" }; },
    getStickerSet() { return { title: "Frost", stickers: [...stickers] }; },
    replaceStickerInSet(uid, name, old, input) {
      assert.equal(uid, 42);
      assert.equal(name, pack.short_name);
      stickers[stickers.findIndex(x => x.file_id === old)] = item(input.sticker);
    },
    deleteStickerFromSet(id) { assert.equal(stickers.pop().file_id, id); },
    addStickerToSet({ sticker }) { stickers.push(item(sticker.sticker)); },
  };
  const alarms = [];
  const engine = new BotEngine(tg, storage, {
    sendScreen() { return { message_id: 55 }; },
    editOrSendScreen() { return { message_id: 55 }; },
  }, "Test", async delay => { alarms.push(delay); });
  let n = 0;
  const msg = (body, id = 42) => engine.handleUpdate({ update_id: ++n,
    message: { from: { id }, chat: { id, type: "private" }, message_id: n, ...body } });
  const click = (data, id = 42) => engine.handleUpdate({ update_id: ++n, callback_query: {
    id: String(n), from: { id }, message: { chat: { id, type: "private" } }, data,
  } });
  const button = () => messages.at(-1).replyMarkup.inline_keyboard[0][0].callback_data;
  const file = i => msg({ document: { file_id: "new" + i, file_name: i + "_Love.webm" } });
  const flush = () => engine.flushDueAlbums(Date.now() + 10000);
  return { storage, tg, click, file, button, flush, stickers, msg, messages, pack, db, alarms };
}

test("only the owner can start replacement, adding a file revokes confirmation", async () => {
  const t = setup();
  await t.click("pack:replace:1", 123);
  assert.equal(t.storage.getFsm(123).state, null);
  await t.click("pack:replace:1");
  await t.file(1);
  await t.flush();
  await t.click(t.button());
  const stale = t.button();
  await t.file(2);
  await t.click(stale);
  assert.equal(t.storage.getNextJob(), null);
  t.db.close();
});

for (const [before, after] of [[13, 2], [2, 13], [10, 10]]) {
  test(`replace ${before} → ${after}, keeping the same pack`, async () => {
    const t = setup(before);
    await t.click("pack:replace:1");
    for (let i = 0; i < after; i++) await t.file(i);
    await t.flush();
    await t.click(t.button());
    assert.equal(t.storage.getNextJob(), null);
    const confirm = t.button();
    await t.click(confirm);
    await t.click(confirm);
    const job = t.storage.getNextJob();
    assert.equal(job.queueFileIds.length, after);
    job.uploadedFileIds = Array.from({ length: after }, (_, i) => "uploaded" + i);
    job.phase = "publish";
    t.storage.saveJob(job);
    for (let i = 0; i < 10 && t.storage.getNextJob(); i++) await processNextJobStep(t.tg, t.storage);
    assert.deepEqual(t.stickers.map(s => s.file_id), job.uploadedFileIds);
    assert.equal(t.storage.getPack(1, 42).items_count, after);
    assert.match(t.messages.at(-1).text, /Все эмодзи заменены/);
    t.db.close();
  });
}

test("share links count distinct visitors and voluntary confirmations separately", async () => {
  const t = setup();
  await t.click("pack:stats:1");
  const token = t.messages.at(-1).text.match(/start=pack_(\w+)/)[1];
  for (const uid of [42, 10, 10, 11]) await t.msg({ text: "/start pack_" + token }, uid);
  for (const uid of [42, 10, 10]) await t.click("added:" + token, uid);
  assert.deepEqual(t.storage.packReach(1), { visitors: 2, confirmed: 1 });
  t.storage.deletePackRecord(1, 42);
  assert.equal(t.storage.visitPack(token, 15), null);
  t.db.close();
});

test("named quick flow preserves the files and chosen title", async () => {
  const t = setup();
  await t.file(1);
  await t.flush();
  await t.click(t.button().replace("fast_emoji", "name_emoji"));
  await t.msg({ text: "CXRNER ❄️" });
  await t.click("emj:publish");
  assert.equal(t.storage.getNextJob().customTitle, "CXRNER ❄️");
  assert.equal(t.storage.getNextJob().queueFileIds.length, 1);
  t.db.close();
});

test("sticker keywords, automatic and manual emoji tags", () => {
  const job = { queueFileIds: [JSON.stringify({ name: "12_Snowman.svg" })],
    uploadedFileIds: ["a"], fallbackEmoji: "🎨" };
  assert.deepEqual(packInput(job, 0).keywords, ["snowman"]);
  assert.deepEqual(packInput(job, 0).emoji_list, ["⛄"]);
  assert.deepEqual(packInput({ ...job, manualTag: true }, 0).emoji_list, ["🎨"]);
});

test("a skipped replacement never causes deletion of the remaining originals", async () => {
  const t = setup(4);
  await t.click("pack:replace:1");
  await t.file(1);
  await t.flush();
  await t.click(t.button());
  await t.click(t.button());
  const job = t.storage.getNextJob();
  job.uploadedFileIds = ["duplicate"];
  job.phase = "publish";
  t.storage.saveJob(job);
  t.tg.replaceStickerInSet = () => true;
  for (let i = 0; i < 5 && t.storage.getNextJob(); i++) await processNextJobStep(t.tg, t.storage);
  assert.equal(t.stickers.length, 4);
  assert.match(t.messages.at(-1).text, /Удаление оставшихся эмодзи остановлено/);
  t.db.close();
});

const tgs = (patch = {}) => gzipSync(JSON.stringify({
  tgs: 1, v: "5.7.4", w: 512, h: 512, fr: 60, ip: 0, op: 180,
  layers: [{ ty: 4, ip: 0, op: 180, shapes: [{ ty: "el", s: { k: [80, 80] } }] }],
  ...patch,
}));

test("TGS validates gzip, dimensions, frame rate, duration and size limits", async () => {
  await checkTgs(tgs());
  await assert.rejects(checkTgs(tgs({ w: 100 })), /512/);
  await assert.rejects(checkTgs(tgs({ fr: 30 })), /60 FPS/);
  await assert.rejects(checkTgs(tgs({ op: 181 })), /3 секунд/);
  await assert.rejects(checkTgs(tgs({ layers: [] })), /слоёв/);
  await assert.rejects(checkTgs(Buffer.alloc(65537)), /64 КБ/);
  await assert.rejects(checkTgs(tgs({ extra: "a".repeat(4200000) })), /4 МБ/);
  await assert.rejects(checkTgs(tgs().subarray(0, 20)), /распаковать/);
});

for (const mode of ["emoji", "sticker", "append", "replace"]) {
  test(`TGS ${mode}: document and forwarded animation keep bytes, format and tags`, async () => {
    const t = setup(2);
    const originals = [tgs(), tgs({ op: 90 })];
    const inputs = [], uploads = [];
    t.tg.downloadFile = id => originals[Number(id)];
    t.tg.uploadStickerFile = (uid, asset, format) => {
      uploads.push({ asset, format });
      return { file_id: "animated" + uploads.length };
    };
    t.tg.createNewStickerSet = set => inputs.push(...set.stickers);
    const replace = t.tg.replaceStickerInSet, append = t.tg.addStickerToSet;
    t.tg.replaceStickerInSet = (...args) => { inputs.push(args[3]); replace(...args); };
    t.tg.addStickerToSet = params => { inputs.push(params.sticker); append(params); };
    if (mode === "replace") await t.click("pack:replace:1");
    if (mode === "append") await t.click("emj:use:1");
    await t.msg({ document: { file_id: "0", file_name: "01_Love.TGS", mime_type: "application/octet-stream" }, media_group_id: "a" });
    await t.msg({ sticker: { file_id: "1", is_animated: true, emoji: "⭐" }, media_group_id: "a" });
    await t.flush();
    if (mode === "replace") {
      await t.click(t.button());
      await t.click(t.button());
    } else if (mode === "append") {
      await t.click("emj:publish");
    } else {
      assert.match(t.messages.at(-1).text, /TGS/);
      assert.doesNotMatch(JSON.stringify(t.messages.at(-1).replyMarkup), /quick:puzzle/);
      await t.click(t.button().replace("fast_emoji", "fast_" + mode));
    }
    for (let i = 0; i < 8 && t.storage.getNextJob(); i++) await processNextJobStep(t.tg, t.storage);
    assert.equal(uploads.length, 2);
    uploads.forEach(({ asset, format }, i) => {
      assert.equal(asset.bytes, originals[i]);
      assert.match(asset.filename, /\.tgs$/);
      assert.equal(format, "animated");
    });
    assert.deepEqual(inputs.map(s => s.format), ["animated", "animated"]);
    assert.deepEqual(inputs.map(s => s.emoji_list[0]), ["❤️", "⭐"]);
    t.db.close();
  });
}

test("invalid TGS prevents replacing any original emoji", async () => {
  const t = setup(2);
  await t.click("pack:replace:1");
  await t.msg({ document: { file_id: "a", mime_type: "application/x-tgsticker", file_name: "broken.tgs" } });
  await t.flush();
  await t.click(t.button());
  await t.click(t.button());
  t.tg.downloadFile = () => gzipSync("broken");
  await processNextJobStep(t.tg, t.storage);
  assert.deepEqual(t.stickers.map(s => s.file_id), ["old0", "old1"]);
  assert.match(t.messages.at(-1).text, /broken\.tgs/);
  t.db.close();
});

test("ZIP ignores metadata, rejects invalid archives and oversized batches", () => {
  assert.throws(() => unpackTgs(Buffer.from("not a zip")), /открыть ZIP/);
  assert.throws(() => unpackTgs(zipSync({ "__MACOSX/._foo.tgs": tgs(), "info.txt": tgs() })), /нет файлов/);
  assert.throws(() => unpackTgs(zipSync({ "bad.tgs": Buffer.alloc(65537) })), /64 КБ/);
  const single = tgs();
  const many = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [i + ".tgs", single]));
  assert.throws(() => unpackTgs(zipSync(many, { level: 0 })), /200/);
});

for (const mode of ["quick", "append", "replace", "stickers"]) {
  test(`ZIP ${mode} keeps filenames, original bytes, order and one download`, async () => {
    const t = setup(2);
    const originals = [tgs(), tgs({ op: 60 })];
    const bytes = zipSync({
      "folder/10_Snowman.TGS": [originals[1], { level: 0 }],
      "folder/2_Love.tgs": originals[0],
      "__MACOSX/folder/._2_Love.tgs": new Uint8Array(1),
    });
    const uploads = [];
    let downloads = 0;
    t.tg.downloadFile = () => { downloads++; return bytes; };
    t.tg.uploadStickerFile = (uid, asset, format) => {
      uploads.push({ asset, format });
      return { file_id: "zip" + uploads.length };
    };
    t.tg.createNewStickerSet = set => {
      assert.equal(uploads.length, 0);
      for (const input of set.stickers) {
        assert.match(input.sticker, /^attach:\/\/tgs_/);
        uploads.push({ asset: set.attachments[input.sticker.slice(9)], format: input.format });
      }
      return true;
    };
    if (mode === "append") await t.click("emj:use:1");
    if (mode === "replace") await t.click("pack:replace:1");
    if (mode === "stickers") await t.click("stk:new");
    await t.msg({ document: { file_id: "archive", file_name: "Pack.ZIP" } });
    await t.flush();
    if (mode === "quick") await t.click(t.button());
    if (mode === "append") await t.click("emj:publish");
    if (mode === "stickers") await t.click("stk:publish");
    if (mode === "replace") { await t.click(t.button()); await t.click(t.button()); }
    const job = t.storage.getNextJob();
    assert.equal(job.totalItems, 2);
    assert.deepEqual(packInput(job, 0).emoji_list, ["❤️"]);
    assert.deepEqual(packInput(job, 1).emoji_list, ["⛄"]);
    for (let i = 0; i < 8 && t.storage.getNextJob(); i++) await processNextJobStep(t.tg, t.storage);
    assert.equal(downloads, 1);
    assert.deepEqual(uploads.map(u => u.format), ["animated", "animated"]);
    for (let i = 0; i < 2; i++) assert.equal(Buffer.compare(uploads[i].asset.bytes, originals[i]), 0);
    t.db.close();
  });
}

test("429 at file 11 waits for retry_after across alarm wakes and keeps ten uploads", async () => {
  const t = setup(0);
  const bytes = tgs();
  const calls = [], notices = [];
  t.tg.downloadFile = () => bytes;
  t.tg.uploadStickerFile = (_, asset) => {
    calls.push(asset.filename);
    if (calls.length === 11) throw new TelegramApiError("uploadStickerFile", 429, "Too Many Requests", 198);
    return { file_id: asset.filename };
  };
  t.tg.editMessageText = msg => notices.push(msg.text);
  let published;
  t.tg.createNewStickerSet = data => { published = data.stickers; };
  for (let i = 1; i <= 20; i++) {
    await t.msg({ document: { file_id: String(i), file_name: i + "_Bass.tgs" }, media_group_id: "a" });
  }
  await t.flush();
  await t.click(t.button());
  for (let i = 0; i < 3; i++) await processNextJobStep(t.tg, t.storage);
  const delay = await processNextJobStep(t.tg, t.storage);
  assert.ok(delay >= 198000 && delay <= 199000);
  assert.match(notices.at(-1), /10\/20.*автоматически/);
  const saved = t.storage.getNextJob();
  assert.equal(saved.processedCount, 10);
  assert.equal(saved.uploadedFileIds.length, 10);
  await processNextJobStep(t.tg, t.storage);
  assert.equal(calls.length, 11);
  const other = { ...saved, id: "other", userId: 55, resumeAt: undefined };
  t.storage.saveJob(other);
  assert.equal(t.storage.getNextJob().id, "other");
  t.storage.deleteJob("other");
  saved.resumeAt = Date.now() - 1;
  t.storage.saveJob(saved);
  for (let i = 0; i < 10 && t.storage.getNextJob(); i++) await processNextJobStep(t.tg, t.storage);
  assert.equal(calls.length, 21);
  assert.equal(calls[11], "emoji_011.tgs");
  assert.equal(new Set(published.map(s => s.sticker)).size, 20);
  t.db.close();
});

test("20-file ZIP recovers from two 299s limits, shrinks publish and appends in order", async ctx => {
  ctx.mock.timers.enable({ apis: ["Date"], now: 1800000000000 });
  const t = setup(0);
  const archive = zipSync(Object.fromEntries(Array.from({length: 20}, (_, i) => [i + ".tgs", tgs({ op: 80 + i })])));
  t.tg.downloadFile = () => archive;
  const client = new TelegramClient("test");
  t.tg.createNewStickerSet = client.createNewStickerSet.bind(client);
  t.tg.addStickerToSet = client.addStickerToSet.bind(client);
  const requests = [], accepted = [], notices = [];
  t.tg.editMessageText = msg => notices.push(msg.text);
  client.callMultipart = (method, fields) => {
    const items = fields.stickers ? JSON.parse(fields.stickers) : [JSON.parse(fields.sticker)];
    requests.push({method, fields, items});
    if (requests.length <= 2) throw new TelegramApiError(method, 429, "retry after 299");
    for (const item of items) accepted.push(fields[item.sticker.slice(9)].bytes);
    return true;
  };
  await t.msg({document: { file_id: "archive", file_name: "Pack.zip" }});
  await t.flush();
  await t.click(t.button());
  for (let i = 0; i < 10 && !requests.length; i++) await processNextJobStep(t.tg, t.storage);
  assert.equal(requests.length, 1);
  assert.match(notices.at(-1), /№1/);
  ctx.mock.timers.tick(120000);
  await t.msg({ text: "/status" });
  assert.equal(t.alarms.at(-1), 180000);
  assert.match(t.messages.at(-1).text, /через 180 с/);
  assert.equal(await processNextJobStep(t.tg, t.storage), 180000);
  ctx.mock.timers.tick(180000);
  await processNextJobStep(t.tg, t.storage);
  assert.match(notices.at(-1), /№2/);
  assert.deepEqual(requests.map(r => r.items.length), [20, 5]);
  ctx.mock.timers.tick(300000);
  await t.msg({ text: "/status" });
  assert.equal(t.alarms.at(-1), 25);
  await processNextJobStep(t.tg, t.storage);
  assert.equal(t.storage.getNextJob().appendIndex, 1);
  assert.equal(requests[2].items.length, 1);
  for (let i = 1; i < 20; i++) {
    const delay = await processNextJobStep(t.tg, t.storage);
    if (i < 19) assert.equal(delay, 2500);
    ctx.mock.timers.tick(delay);
  }
  assert.equal(t.storage.getNextJob().phase, "finalize");
  assert.equal(accepted.length, 20);
  for (const [i, bytes] of accepted.entries()) {
    assert.equal(Buffer.compare(bytes, tgs({ op: 80 + i })), 0);
  }
  for (const r of requests.slice(3)) {
    assert.equal(r.method, "addStickerToSet");
    assert.equal(r.fields.name, requests[2].fields.name);
    assert.equal(Object.keys(r.fields).filter(k => k.startsWith("tgs_")).length, 1);
  }
  t.db.close();
});

test("status does not expose a different user's pack", async () => {
  const t = setup();
  await t.msg({ text: "/status" }, 123);
  assert.match(t.messages.at(-1).text, /Активной сборки нет/);
  assert.equal(t.messages.at(-1).replyMarkup, undefined);
  await t.msg({ text: "/status" });
  assert.match(t.messages.at(-1).replyMarkup.inline_keyboard[0][0].url, /frost_by_test_bot/);
  t.db.close();
});

test("429 during append resumes at the first outstanding position", async () => {
  const t = setup(1);
  const bytes = tgs();
  t.tg.downloadFile = () => bytes;
  t.tg.uploadStickerFile = (_, asset) => ({file_id: asset.filename});
  const calls = [];
  t.tg.addStickerToSet = ({sticker}) => {
    calls.push(sticker.sticker);
    if (calls.length === 2) throw new TelegramApiError("addStickerToSet", 429, "retry after 60");
  };
  await t.click("emj:use:1");
  for (let i = 0; i < 3; i++) await t.msg({document: {file_id: String(i), file_name: i+".tgs"}});
  await t.click("emj:publish");
  for (let i = 0; i < 3; i++) await processNextJobStep(t.tg, t.storage);
  const job = t.storage.getNextJob();
  assert.equal(job.appendIndex, 1);
  job.resumeAt = 0;
  t.storage.saveJob(job);
  await processNextJobStep(t.tg, t.storage);
  assert.deepEqual(calls, ["emoji_001.tgs", "emoji_002.tgs", "emoji_002.tgs", "emoji_003.tgs"]);
  t.db.close();
});
