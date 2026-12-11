"""Verified Telegram Premium Custom Emoji catalog from emoji.wivvi.net (Telegram iOS Icons).

Rules enforced per https://emoji.wivvi.net/llms.txt:
- Every emoji ID is strictly from the official 400-icon tgiosicons list.
- In HTML message text / captions, use `ce(...)` -> `<tg-emoji emoji-id="...">fallback</tg-emoji>`.
- In InlineKeyboardButton / KeyboardButton, use `eid(...)` in `icon_custom_emoji_id`
  and keep plain Unicode emojis OUT of `button.text`.
- Never use `<tg-emoji>` in `callback.answer()` toasts/alerts or bot command descriptions.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final


@dataclass(frozen=True, slots=True)
class PremiumEmoji:
    """Single Telegram Premium custom emoji entry."""

    fallback: str
    emoji_id: str

    def html(self) -> str:
        """Render as Telegram HTML `<tg-emoji>` tag."""
        return f'<tg-emoji emoji-id="{self.emoji_id}">{self.fallback}</tg-emoji>'

    @property
    def id(self) -> str:
        """Numeric custom_emoji_id string for `icon_custom_emoji_id`."""
        return self.emoji_id


class E:
    """Typed namespace of verified premium emojis from emoji.wivvi.net."""

    # Brand, Hero & Accents
    PUZZLE: Final = PremiumEmoji("🧩", "5837069325034331827")
    ANVIL: Final = PremiumEmoji("🔨", "5836997023554870252")
    ANVIL_FILL: Final = PremiumEmoji("🔨", "5836866396419530588")
    DIAMOND_SPARKLE: Final = PremiumEmoji("💎", "5836907383292436018")
    DIAMOND: Final = PremiumEmoji("💎", "6037083366438737901")
    CRYSTAL: Final = PremiumEmoji("💎", "6007983438294949171")
    CRYSTAL_BIG: Final = PremiumEmoji("💎", "5888528410539466554")
    CROWN: Final = PremiumEmoji("👑", "5805553606635559688")
    SPARKLES: Final = PremiumEmoji("✨", "5890925363067886150")
    MAGIC_WAND: Final = PremiumEmoji("🪄", "6021792097454002931")
    BRUSH_SPARKLE: Final = PremiumEmoji("🖌", "5811925731785052842")
    BRUSH: Final = PremiumEmoji("🖌", "6050679691004612757")
    PEN: Final = PremiumEmoji("🖍", "5771798621137670637")
    STAR: Final = PremiumEmoji("⭐️", "6034923938486684992")
    STAR_TG: Final = PremiumEmoji("⭐️", "6028338546736107668")
    BOLT: Final = PremiumEmoji("⚡", "5884428842780594914")
    BOLT_PLUS: Final = PremiumEmoji("⚡️", "5922272602784534896")
    CONFETTI: Final = PremiumEmoji("🎉", "6041731551845159060")
    HEART: Final = PremiumEmoji("❤️", "5938368005611195877")
    NEW: Final = PremiumEmoji("🆕", "5895669571058142797")

    # Loading & Animation
    LOADING: Final = PremiumEmoji("✨", "5778226250149532337")
    LOADING_ALT: Final = PremiumEmoji("✨", "5778647930038653243")
    STOPWATCH: Final = PremiumEmoji("⏲️", "6037268453759389862")
    HOURGLASS: Final = PremiumEmoji("⌛️", "5891211339170326418")

    # Stickers & Emoji Creation
    STICKER: Final = PremiumEmoji("🏷", "6039565797406282001")
    ADD_STICKER: Final = PremiumEmoji("🙂", "5774034804450267485")
    SMILE_SPARKLE: Final = PremiumEmoji("😀", "5935824500208702046")
    SMILE: Final = PremiumEmoji("🙂", "6028315147754278596")
    EDIT_EMOJI: Final = PremiumEmoji("🙂", "6039587087559168309")
    FACE_FRAME: Final = PremiumEmoji("🫥", "5812150667812280629")

    # Media, Images, Cropping & Grids
    PHOTO: Final = PremiumEmoji("🖼", "6030466823290360017")
    ADD_PHOTO: Final = PremiumEmoji("📷", "6048896442058150625")
    PANORAMA: Final = PremiumEmoji("🖼", "5775903948447682435")
    GRID: Final = PremiumEmoji("🖼", "5890840627658102916")
    GRID_OFF: Final = PremiumEmoji("🖼", "5776253421346625666")
    CROP: Final = PremiumEmoji("✂️", "5771880672192893347")
    FULLSCREEN: Final = PremiumEmoji("↔️", "5778479949572738874")
    EXPAND: Final = PremiumEmoji("↔️", "5895534923833413814")
    COLLAPSE: Final = PremiumEmoji("↔️", "5893316448670978477")
    SHAPES: Final = PremiumEmoji("⚪️", "5884094183223857554")
    SQUARE: Final = PremiumEmoji("⬜️", "5884089033558070257")
    CIRCLE: Final = PremiumEmoji("⚪️", "5884332803016891855")
    PIPETTE: Final = PremiumEmoji("👩‍🎨", "5769635757211784031")
    BRIGHTNESS: Final = PremiumEmoji("☀️", "5769527287812723055")
    CONTRAST: Final = PremiumEmoji("🪙", "5778613750688911681")
    FLASH: Final = PremiumEmoji("📸", "5881806211195605908")
    DROP: Final = PremiumEmoji("💧", "6050632433479455053")

    # Files, Folders & Packs
    CARDS_STACK: Final = PremiumEmoji("📦", "5778672437122045013")
    CUBE: Final = PremiumEmoji("📦", "5884479287171485878")
    FILE: Final = PremiumEmoji("📁", "6037475557082403885")
    DOC_LINES: Final = PremiumEmoji("📄", "6050643982646513651")
    COPY: Final = PremiumEmoji("📄", "6034969813032374911")
    FOLDER: Final = PremiumEmoji("📂", "6039630677182254664")
    FOLDER_NEW: Final = PremiumEmoji("📁", "5805648413743651862")
    FOLDER_CHECK: Final = PremiumEmoji("📂", "6039348811363520645")
    LIST: Final = PremiumEmoji("🗂", "5766994197705921104")
    PAPERCLIP: Final = PremiumEmoji("📎", "6039451237743595514")
    UPLOAD: Final = PremiumEmoji("⬆️", "5963103826075456248")
    DOWNLOAD_CIRCLE: Final = PremiumEmoji("⬇️", "6037157012242960559")
    SAVE: Final = PremiumEmoji("⬇️", "6032745346390560408")
    SEND: Final = PremiumEmoji("⬆️", "6039391666547201160")

    # Settings, Quality & Controls
    SETTINGS: Final = PremiumEmoji("⚙", "6032742198179532882")
    SETTINGS_IOS: Final = PremiumEmoji("⚙️", "5904258298764334001")
    QUALITY_AUTO: Final = PremiumEmoji("⚙️", "5850332476102153487")
    QUALITY_HD: Final = PremiumEmoji("⚙️", "5850392884817172292")
    QUALITY_FHD: Final = PremiumEmoji("⚙️", "5924722061288150929")
    TOGGLES: Final = PremiumEmoji("🎛", "5776424837786374634")
    SLIDERS: Final = PremiumEmoji("🎛", "5771449289972650710")

    # Navigation, Actions & Status
    BACK: Final = PremiumEmoji("⬅️", "5960671702059848143")
    HOME: Final = PremiumEmoji("🏠", "6042137469204303531")
    REPEAT: Final = PremiumEmoji("🔁", "6030657343744644592")
    EDIT: Final = PremiumEmoji("✏️", "6039779802741739617")
    PENCIL: Final = PremiumEmoji("✏", "6039614175917903752")
    TRASH: Final = PremiumEmoji("🗑", "6039522349517115015")
    CHECK: Final = PremiumEmoji("✅", "5774022692642492953")
    CHECK_ALL: Final = PremiumEmoji("✅", "6041919344995209164")
    VERIFIED: Final = PremiumEmoji("✅", "5938252440926163756")
    CROSS: Final = PremiumEmoji("❌", "5774077015388852135")
    ADD_MORE: Final = PremiumEmoji("➕", "5882207227997066107")
    SORT_DOWN: Final = PremiumEmoji("📰", "5893057118545646106")
    LINK: Final = PremiumEmoji("🔗", "6028171274939797252")
    LINK_SPARKLE: Final = PremiumEmoji("🔗", "5769289093221454192")
    CODE: Final = PremiumEmoji("🔨", "5940433880585605708")
    KEYBOARD: Final = PremiumEmoji("⌨", "6039404727542747508")
    EYE: Final = PremiumEmoji("👁", "6037397706505195857")
    SHARE: Final = PremiumEmoji("📺", "6039391078136681499")
    TAG: Final = PremiumEmoji("🏷", "5886285355279193209")
    TEXT_SPARKLE: Final = PremiumEmoji("🔡", "5767262289564536912")
    MSG_SPARKLE: Final = PremiumEmoji("💬", "5767244474040192942")

    # Meta, Info & Stats
    INFO: Final = PremiumEmoji("ℹ", "6028435952299413210")
    QUESTION: Final = PremiumEmoji("❓", "6030848053177486888")
    WARNING: Final = PremiumEmoji("❗️", "6030563507299160824")
    CALENDAR: Final = PremiumEmoji("📅", "5890937706803894250")
    STATS: Final = PremiumEmoji("📊", "5936143551854285132")
    BOT: Final = PremiumEmoji("🤖", "6030400221232501136")
    TELEGRAM: Final = PremiumEmoji("✈️", "6028346797368283073")
    SHIELD_CHECK: Final = PremiumEmoji("🛡", "6030445631921721471")
    IDEA: Final = PremiumEmoji("💡", "5891120964468480450")

    # Step badges
    LEVEL_1: Final = PremiumEmoji("1️⃣", "5794164805065514131")
    LEVEL_2: Final = PremiumEmoji("2️⃣", "5794085322400733645")
    LEVEL_3: Final = PremiumEmoji("3️⃣", "5794280000383358988")
    LEVEL_4: Final = PremiumEmoji("4️⃣", "5794241397217304511")


def all_catalog_emojis() -> dict[str, PremiumEmoji]:
    """Return every PremiumEmoji defined in `E` (useful for verification tests)."""
    return {
        name: value
        for name, value in vars(E).items()
        if isinstance(value, PremiumEmoji)
    }
