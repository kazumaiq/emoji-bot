import { source } from "./pack_media.ts";
import type { BuildJob, InputSticker } from "./types.ts";

const tags: [RegExp, string][] = [
  [/snowman|снеговик/, "⛄"], [/santa|мороз|санта/, "🎅"], [/tree|ёлк|елк/, "🎄"],
  [/snow|winter|frost|снег|зим/, "❄️"], [/gift|подар/, "🎁"], [/fang|клык|вампир/, "🧛"],
  [/devil|демон|черт/, "😈"], [/star|звезд|звёзд/, "⭐"], [/orbit|планет/, "🪐"],
  [/love|heart|любов|серд/, "❤️"], [/bass|headphone|наушник/, "🎧"], [/music|музык|нота/, "🎵"],
  [/lol|laugh|сме|ахах/, "😂"], [/cool|крут|очки/, "😎"], [/fire|flame|огонь/, "🔥"],
  [/angry|зло|ярост/, "😡"], [/sad|груст/, "😔"], [/cry|плач/, "😭"], [/happy|smile|улыб/, "😊"],
  [/kiss|поцел/, "😘"], [/skull|череп/, "💀"], [/cat|кот/, "🐱"], [/dog|собак/, "🐶"],
  [/lightning|молни/, "⚡"], [/crown|корон/, "👑"], [/diamond|алмаз/, "💎"],
  [/check|галоч/, "✅"], [/cross|крест/, "❌"], [/like|лайк/, "👍"], [/rocket|ракет/, "🚀"],
];

export function packInput(job: BuildJob, i: number): InputSticker {
  const item = source(job.queueFileIds![i]);
  const words = item.name.replace(/\.[^.]+$/, "").replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  const keywords = [...new Set(words)].filter(w => w.length <= 20).slice(0, 3);
  const match = tags.find(([pattern]) => words.some(word => pattern.test(word)));
  const tag = job.manualTag ? job.fallbackEmoji : (item.emoji || match?.[1] || job.fallbackEmoji);
  return {
    sticker: job.uploadedFileIds[i],
    format: item.tgs ? "animated" : item.video ? "video" : "static",
    emoji_list: [tag],
    ...(keywords.length ? { keywords } : {}),
  };
}
