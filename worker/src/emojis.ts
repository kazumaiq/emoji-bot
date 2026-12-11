/** Verified Telegram Premium Custom Emoji catalog (emoji.wivvi.net) & message effects. */

export class PremiumEmoji {
  constructor(
    public readonly fallback: string,
    public readonly emojiId: string,
  ) {}

  html(): string {
    return `<tg-emoji emoji-id="${this.emojiId}">${this.fallback}</tg-emoji>`;
  }

  get id(): string {
    return this.emojiId;
  }
}

export const E = {
  // Brand, Hero & Accents
  PUZZLE: new PremiumEmoji("🧩", "5837069325034331827"),
  ANVIL: new PremiumEmoji("🔨", "5836997023554870252"),
  ANVIL_FILL: new PremiumEmoji("🔨", "5836866396419530588"),
  DIAMOND_SPARKLE: new PremiumEmoji("💎", "5836907383292436018"),
  DIAMOND: new PremiumEmoji("💎", "6037083366438737901"),
  CRYSTAL: new PremiumEmoji("💎", "6007983438294949171"),
  CRYSTAL_BIG: new PremiumEmoji("💎", "5888528410539466554"),
  CROWN: new PremiumEmoji("👑", "5805553606635559688"),
  SPARKLES: new PremiumEmoji("✨", "5890925363067886150"),
  MAGIC_WAND: new PremiumEmoji("🪄", "6021792097454002931"),
  BRUSH_SPARKLE: new PremiumEmoji("🖌", "5811925731785052842"),
  BRUSH: new PremiumEmoji("🖌", "6050679691004612757"),
  PEN: new PremiumEmoji("🖍", "5771798621137670637"),
  STAR: new PremiumEmoji("⭐️", "6034923938486684992"),
  STAR_TG: new PremiumEmoji("⭐️", "6028338546736107668"),
  BOLT: new PremiumEmoji("⚡", "5884428842780594914"),
  BOLT_PLUS: new PremiumEmoji("⚡️", "5922272602784534896"),
  CONFETTI: new PremiumEmoji("🎉", "6041731551845159060"),
  HEART: new PremiumEmoji("❤️", "5938368005611195877"),
  NEW: new PremiumEmoji("🆕", "5895669571058142797"),

  // Loading & Animation
  LOADING: new PremiumEmoji("✨", "5778226250149532337"),
  LOADING_ALT: new PremiumEmoji("✨", "5778647930038653243"),
  STOPWATCH: new PremiumEmoji("⏲️", "6037268453759389862"),
  HOURGLASS: new PremiumEmoji("⌛️", "5891211339170326418"),

  // Stickers & Emoji Creation
  STICKER: new PremiumEmoji("🏷", "6039565797406282001"),
  ADD_STICKER: new PremiumEmoji("🙂", "5774034804450267485"),
  SMILE_SPARKLE: new PremiumEmoji("😀", "5935824500208702046"),
  SMILE: new PremiumEmoji("🙂", "6028315147754278596"),
  EDIT_EMOJI: new PremiumEmoji("🙂", "6039587087559168309"),
  FACE_FRAME: new PremiumEmoji("🫥", "5812150667812280629"),

  // Media, Images, Cropping & Grids
  PHOTO: new PremiumEmoji("🖼", "6030466823290360017"),
  ADD_PHOTO: new PremiumEmoji("📷", "6048896442058150625"),
  PANORAMA: new PremiumEmoji("🖼", "5775903948447682435"),
  GRID: new PremiumEmoji("🖼", "5890840627658102916"),
  GRID_OFF: new PremiumEmoji("🖼", "5776253421346625666"),
  CROP: new PremiumEmoji("✂️", "5771880672192893347"),
  FULLSCREEN: new PremiumEmoji("↔️", "5778479949572738874"),
  EXPAND: new PremiumEmoji("↔️", "5895534923833413814"),
  COLLAPSE: new PremiumEmoji("↔️", "5893316448670978477"),
  SHAPES: new PremiumEmoji("⚪️", "5884094183223857554"),
  SQUARE: new PremiumEmoji("⬜️", "5884089033558070257"),
  CIRCLE: new PremiumEmoji("⚪️", "5884332803016891855"),
  PIPETTE: new PremiumEmoji("👩‍🎨", "5769635757211784031"),
  BRIGHTNESS: new PremiumEmoji("☀️", "5769527287812723055"),
  CONTRAST: new PremiumEmoji("🪙", "5778613750688911681"),
  FLASH: new PremiumEmoji("📸", "5881806211195605908"),
  DROP: new PremiumEmoji("💧", "6050632433479455053"),

  // Files, Folders & Packs
  CARDS_STACK: new PremiumEmoji("📦", "5778672437122045013"),
  CUBE: new PremiumEmoji("📦", "5884479287171485878"),
  FILE: new PremiumEmoji("📁", "6037475557082403885"),
  DOC_LINES: new PremiumEmoji("📄", "6050643982646513651"),
  COPY: new PremiumEmoji("📄", "6034969813032374911"),
  FOLDER: new PremiumEmoji("📂", "6039630677182254664"),
  FOLDER_NEW: new PremiumEmoji("📁", "5805648413743651862"),
  FOLDER_CHECK: new PremiumEmoji("📂", "6039348811363520645"),
  LIST: new PremiumEmoji("🗂", "5766994197705921104"),
  PAPERCLIP: new PremiumEmoji("📎", "6039451237743595514"),
  UPLOAD: new PremiumEmoji("⬆️", "5963103826075456248"),
  DOWNLOAD_CIRCLE: new PremiumEmoji("⬇️", "6037157012242960559"),
  SAVE: new PremiumEmoji("⬇️", "6032745346390560408"),
  SEND: new PremiumEmoji("⬆️", "6039391666547201160"),

  // Settings, Quality & Controls
  SETTINGS: new PremiumEmoji("⚙", "6032742198179532882"),
  SETTINGS_IOS: new PremiumEmoji("⚙️", "5904258298764334001"),
  QUALITY_AUTO: new PremiumEmoji("⚙️", "5850332476102153487"),
  QUALITY_HD: new PremiumEmoji("⚙️", "5850392884817172292"),
  QUALITY_FHD: new PremiumEmoji("⚙️", "5924722061288150929"),
  TOGGLES: new PremiumEmoji("🎛", "5776424837786374634"),
  SLIDERS: new PremiumEmoji("🎛", "5771449289972650710"),

  // Navigation, Actions & Status
  BACK: new PremiumEmoji("⬅️", "5960671702059848143"),
  HOME: new PremiumEmoji("🏠", "6042137469204303531"),
  REPEAT: new PremiumEmoji("🔁", "6030657343744644592"),
  EDIT: new PremiumEmoji("✏️", "6039779802741739617"),
  PENCIL: new PremiumEmoji("✏", "6039614175917903752"),
  TRASH: new PremiumEmoji("🗑", "6039522349517115015"),
  CHECK: new PremiumEmoji("✅", "5774022692642492953"),
  CHECK_ALL: new PremiumEmoji("✅", "6041919344995209164"),
  VERIFIED: new PremiumEmoji("✅", "5938252440926163756"),
  CROSS: new PremiumEmoji("❌", "5774077015388852135"),
  ADD_MORE: new PremiumEmoji("➕", "5882207227997066107"),
  SORT_DOWN: new PremiumEmoji("📰", "5893057118545646106"),
  LINK: new PremiumEmoji("🔗", "6028171274939797252"),
  LINK_SPARKLE: new PremiumEmoji("🔗", "5769289093221454192"),
  CODE: new PremiumEmoji("🔨", "5940433880585605708"),
  KEYBOARD: new PremiumEmoji("⌨", "6039404727542747508"),
  EYE: new PremiumEmoji("👁", "6037397706505195857"),
  SHARE: new PremiumEmoji("📺", "6039391078136681499"),
  TAG: new PremiumEmoji("🏷", "5886285355279193209"),
  TEXT_SPARKLE: new PremiumEmoji("🔡", "5767262289564536912"),
  MSG_SPARKLE: new PremiumEmoji("💬", "5767244474040192942"),

  // Meta, Info & Stats
  INFO: new PremiumEmoji("ℹ", "6028435952299413210"),
  QUESTION: new PremiumEmoji("❓", "6030848053177486888"),
  WARNING: new PremiumEmoji("❗️", "6030563507299160824"),
  CALENDAR: new PremiumEmoji("📅", "5890937706803894250"),
  STATS: new PremiumEmoji("📊", "5936143551854285132"),
  BOT: new PremiumEmoji("🤖", "6030400221232501136"),
  TELEGRAM: new PremiumEmoji("✈️", "6028346797368283073"),
  SHIELD_CHECK: new PremiumEmoji("🛡", "6030445631921721471"),
  IDEA: new PremiumEmoji("💡", "5891120964468480450"),

  // Step badges
  LEVEL_1: new PremiumEmoji("1️⃣", "5794164805065514131"),
  LEVEL_2: new PremiumEmoji("2️⃣", "5794085322400733645"),
  LEVEL_3: new PremiumEmoji("3️⃣", "5794280000383358988"),
  LEVEL_4: new PremiumEmoji("4️⃣", "5794241397217304511"),
} as const;

export interface MessageEffect {
  key: string;
  title: string;
  iconEmoji: string;
  effectId: string | null;
}

export const EFFECTS: Record<string, MessageEffect> = {
  fire: { key: "fire", title: "Огонь", iconEmoji: "🔥", effectId: "5104841245755180586" },
  sparkles: { key: "sparkles", title: "Искры", iconEmoji: "✨", effectId: "5089460564141278042" },
  confetti: { key: "confetti", title: "Конфетти", iconEmoji: "🎉", effectId: "5046509860389126442" },
  diamond: { key: "diamond", title: "Алмаз", iconEmoji: "💎", effectId: "4965608262968804599" },
  heart: { key: "heart", title: "Сердца", iconEmoji: "❤️", effectId: "5159385139981059251" },
  off: { key: "off", title: "Выключены", iconEmoji: "🚫", effectId: null },
};

export const EFFECT_ORDER = ["fire", "sparkles", "confetti", "diamond", "heart", "off"] as const;

export function getEffectId(effectKey: string, fallbackKey = "fire"): string | null {
  const preset = EFFECTS[effectKey] ?? EFFECTS[fallbackKey];
  return preset ? preset.effectId : null;
}

export function nextEffectKey(currentKey: string): string {
  const idx = EFFECT_ORDER.indexOf(currentKey as (typeof EFFECT_ORDER)[number]);
  if (idx < 0) return EFFECT_ORDER[0];
  return EFFECT_ORDER[(idx + 1) % EFFECT_ORDER.length];
}

const EMOJI_ID_TO_FALLBACK = new Map<string, string>(
  Object.values(E).map((item) => [item.emojiId, item.fallback]),
);

export function fallbackForEmojiId(emojiId?: string): string {
  if (!emojiId) return "";
  return EMOJI_ID_TO_FALLBACK.get(emojiId) ?? "";
}
