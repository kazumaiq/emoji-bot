import svgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import { renderSvg } from "./svg.ts";
/** Cloudflare Workers Free entrypoint + SQLite Durable Object for Telegram Emoji Studio Bot.
 *
 * Runs 100% on the Cloudflare Workers Free plan (NO Containers, NO $5 Paid plan required):
 * - SQLite-backed Durable Object (`EmojiBotContainer`) stores users, packs, FSM, queues & jobs.
 * - Pre-rendered animated MP4 studio banners served from Cloudflare Workers Static Assets (`ASSETS`).
 * - Batched Durable Object Alarms process puzzles/packs without hitting Free subrequest limits.
 * - Opening `/` or `/health` or `/setup` from any phone browser auto-registers Telegram Webhook.
 */

import { DurableObject } from "cloudflare:workers";
import { BOT_COMMANDS, BotEngine, parseRequiredChannels } from "./bot_engine.ts";
import { decodeJpegWasm, decodeWebpWasm, encodeWebpWasm } from "./codecs.ts";
import { registerDefaultCodecs } from "./image_engine.ts";
import { processNextJobStep } from "./jobs.ts";
import { BannerNav } from "./media_nav.ts";
import { BotStorage } from "./storage.ts";
import { TelegramClient } from "./telegram.ts";
import type { Env, TgUpdate } from "./types.ts";

registerDefaultCodecs({
  decodeSvg: bytes => renderSvg(bytes, svgWasm),
  decodeJpeg: decodeJpegWasm,
  decodeWebp: decodeWebpWasm,
  encodeWebp: encodeWebpWasm,
});

function resolveBotToken(env: Env): string {
  return (env.BOT_TOKEN || env.TELEGRAM_BOT_TOKEN || env.TOKEN || "").trim();
}

function normalizeWebhookPath(raw?: string): string {
  const path = (raw || "/webhook").trim();
  if (!path) return "/webhook";
  return path.startsWith("/") ? path : `/${path}`;
}

function renderStatusHtml(info: Record<string, unknown>, origin: string): string {
  const ok = Boolean(info.ok);
  const bot = typeof info.bot === "string" ? info.bot : null;
  const err = typeof info.error === "string" ? info.error : null;
  const hint = typeof info.hint === "string" ? info.hint : null;
  const webhookUrl = typeof info.webhook_url === "string" ? info.webhook_url : "";
  const pending = typeof info.pending_updates === "number" ? info.pending_updates : 0;
  const lastErr = typeof info.last_webhook_error === "string" ? info.last_webhook_error : null;

  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>EmojiStudio Bot — Cloudflare Workers Free</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f131a; color: #eef2f8; display: grid; place-items: center; min-height: 100vh; padding: 16px; box-sizing: border-box; }
    .card { width: 100%; max-width: 440px; background: #171d27; border: 1px solid #283345; border-radius: 18px; padding: 22px; box-shadow: 0 18px 50px rgba(0,0,0,.4); }
    .badge { display: inline-block; padding: 5px 11px; border-radius: 999px; font-size: 13px; font-weight: 600; background: ${ok ? "#123828" : "#3f1a1f"}; color: ${ok ? "#4ee39c" : "#ff7b89"}; margin-bottom: 12px; }
    h1 { margin: 0 0 8px; font-size: 21px; }
    p { margin: 6px 0; color: #b5c1d4; font-size: 14px; line-height: 1.5; word-break: break-word; }
    code { background: #0d1118; padding: 2px 6px; border-radius: 6px; font-size: 12px; color: #8ec5ff; }
    .btn { display: block; text-align: center; text-decoration: none; margin-top: 14px; padding: 12px 16px; border-radius: 12px; font-weight: 600; font-size: 15px; }
    .primary { background: #2d7ff9; color: #fff; }
    .secondary { background: #232c3b; color: #dce6f5; }
    .box { margin-top: 14px; padding: 12px; background: #10151f; border-radius: 12px; border: 1px solid #232d3d; font-size: 13px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${ok ? "● Бот активен (Workers Free)" : "● Требуется настройка"}</div>
    <h1>💎 EmojiStudio Bot</h1>
    ${
      ok
        ? `<p>Бот <b>${bot ?? ""}</b> подключён через Cloudflare Workers Free + SQLite Durable Objects.</p>
           <div class="box">
             <p><b>Webhook:</b> <code>${webhookUrl}</code></p>
             <p><b>Очередь Telegram:</b> ${pending}</p>
             ${lastErr ? `<p><b>Последняя ошибка Telegram:</b> <code>${lastErr}</code></p>` : ""}
           </div>
           ${bot ? `<a class="btn primary" href="https://t.me/${bot.replace(/^@/, "")}">Открыть ${bot} в Telegram</a>` : ""}
           <a class="btn secondary" href="${origin}/setup">Переподключить Webhook</a>`
        : `<p><b>Ошибка:</b> ${err ?? "Неизвестная ошибка"}</p>
           ${hint ? `<div class="box"><p>${hint}</p></div>` : ""}
           <a class="btn secondary" href="${origin}/setup">Повторить проверку</a>`
    }
  </div>
</body>
</html>`;
}

/** SQLite-backed Durable Object powering persistent state, image processing & Alarm batch jobs. */
export class EmojiBotContainer extends DurableObject<Env> {
  private storageRepo: BotStorage | null = null;
  private tgClient: TelegramClient | null = null;
  private botEngine: BotEngine | null = null;
  private lastToken = "";

  private ensureRuntime(): {
    storage: BotStorage;
    tg: TelegramClient;
    engine: BotEngine;
  } {
    const token = resolveBotToken(this.env);
    if (!token) {
      throw new Error(
        "BOT_TOKEN не задан в Variables and Secrets воркера!",
      );
    }

    if (!this.storageRepo) {
      const defaultEffects = (this.env.DEFAULT_EFFECTS_ENABLED ?? "true").toLowerCase() !== "false";
      const defaultAnim = (this.env.DEFAULT_ANIMATIONS_ENABLED ?? "true").toLowerCase() !== "false";
      this.storageRepo = new BotStorage(
        this.ctx.storage.sql,
        defaultEffects ? "fire" : "off",
        defaultAnim,
      );
    }

    if (!this.tgClient || this.lastToken !== token) {
      this.tgClient = new TelegramClient(token);
      this.lastToken = token;
      const brand = (this.env.BRAND_NAME || "EmojiStudio").trim() || "EmojiStudio";
      const adminIds = new Set(
        (this.env.ADMIN_IDS || "")
          .split(",")
          .map((s) => Number.parseInt(s.trim(), 10))
          .filter((n) => Number.isFinite(n) && n > 0),
      );
      const requiredChannels = parseRequiredChannels(this.env.REQUIRED_CHANNELS);
      const nav = new BannerNav(this.tgClient, this.storageRepo, this.env.ASSETS, brand);
      this.botEngine = new BotEngine(
        this.tgClient,
        this.storageRepo,
        nav,
        brand,
        async (delayMs = 25) => {
          const target = Date.now() + Math.max(10, delayMs);
          const existing = await this.ctx.storage.getAlarm();
          if (existing === null || target < existing) {
            await this.ctx.storage.setAlarm(target);
          }
        },
        adminIds,
        requiredChannels,
      );
    }

    return {
      storage: this.storageRepo,
      tg: this.tgClient,
      engine: this.botEngine!,
    };
  }

  private buildWebhookSig(origin: string): { fullUrl: string; secret?: string; sig: string } {
    const webhookPath = normalizeWebhookPath(this.env.WEBHOOK_PATH);
    const fullUrl = `${origin.replace(/\/+$/, "")}${webhookPath}`;
    const secret = (this.env.WEBHOOK_SECRET || "").trim() || undefined;
    return {
      fullUrl,
      secret,
      sig: `${fullUrl}|${secret ? "1" : "0"}|v5`,
    };
  }

  private async syncTelegramCommands(tg: TelegramClient): Promise<void> {
    // Show slash commands ONLY in private chats so we never clutter group chat `/` menus
    await tg.setMyCommands(BOT_COMMANDS, { type: "all_private_chats" });
    try {
      await tg.deleteMyCommands({ type: "all_group_chats" });
      await tg.deleteMyCommands({ type: "default" });
    } catch {
      // non-fatal cleanup
    }
  }

  private async ensureWebhookSetup(origin: string, force: boolean): Promise<Record<string, unknown>> {
    const token = resolveBotToken(this.env);
    const brand = (this.env.BRAND_NAME || "EmojiStudio").trim() || "EmojiStudio";

    if (!token) {
      return {
        ok: false,
        status: "missing_token",
        mode: "cloudflare-workers-free",
        brand,
        error: "BOT_TOKEN не задан в переменных окружения воркера.",
        hint: "Открой Cloudflare Dashboard → Workers & Pages → emoji-bot → Settings → Variables and Secrets → добавь Secret/Variable с именем BOT_TOKEN (токен от @BotFather) и нажми Deploy.",
      };
    }

    const { storage, tg } = this.ensureRuntime();
    const { fullUrl, secret, sig: setupSignature } = this.buildWebhookSig(origin);

    const me = await tg.getMe();
    const lastSig = storage.getMeta("webhook_sig");

    let registeredNow = false;
    if (force || lastSig !== setupSignature) {
      await this.syncTelegramCommands(tg);
      await tg.setWebhook(fullUrl, secret, ["message", "callback_query", "inline_query"]);
      storage.setMeta("webhook_sig", setupSignature);
      registeredNow = true;
    }

    const whInfo = await tg.getWebhookInfo();
    // Double-check Telegram actually points to our URL (in case webhook was cleared externally)
    if (!registeredNow && whInfo.url !== fullUrl) {
      await this.syncTelegramCommands(tg);
      await tg.setWebhook(fullUrl, secret, ["message", "callback_query", "inline_query"]);
      storage.setMeta("webhook_sig", setupSignature);
      registeredNow = true;
    }

    const fallbackChannels = parseRequiredChannels(this.env.REQUIRED_CHANNELS);
    const dynChannels = storage.getDynamicRequiredChannels(fallbackChannels);
    return {
      ok: true,
      status: "ok",
      mode: "cloudflare-workers-free",
      brand,
      bot: me.username ? `@${me.username}` : String(me.id),
      required_channels_enabled: dynChannels.enabled,
      required_channels: dynChannels.channels.map((c) => c.chatId),
      webhook_url: fullUrl,
      webhook_registered: true,
      registered_now: registeredNow,
      pending_updates: whInfo.pending_update_count ?? 0,
      last_webhook_error: whInfo.last_error_message ?? null,
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const webhookPath = normalizeWebhookPath(this.env.WEBHOOK_PATH);

    // Health & auto-setup routes (GET /, /health, /setup)
    if (
      request.method === "GET" &&
      (url.pathname === "/" || url.pathname === "/health" || url.pathname === "/setup")
    ) {
      const force = url.pathname === "/setup" || url.searchParams.get("force") === "1";
      let payload: Record<string, unknown>;
      try {
        payload = await this.ensureWebhookSetup(url.origin, force);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        payload = {
          ok: false,
          status: "error",
          mode: "cloudflare-workers-free",
          error: message,
          hint: "Проверь корректность BOT_TOKEN (от @BotFather) в Settings → Variables and Secrets.",
        };
      }

      const accept = request.headers.get("accept") ?? "";
      const wantsHtml =
        url.pathname !== "/health" &&
        url.searchParams.get("format") !== "json" &&
        accept.includes("text/html");

      if (wantsHtml) {
        return new Response(renderStatusHtml(payload, url.origin), {
          status: payload.ok ? 200 : 500,
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      }
      return Response.json(payload, { status: payload.ok ? 200 : 500 });
    }

    // Telegram Webhook POST
    if (request.method === "POST" && url.pathname === webhookPath) {
      const expectedSecret = (this.env.WEBHOOK_SECRET || "").trim();
      if (expectedSecret) {
        const provided = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
        if (provided !== expectedSecret) {
          return new Response("Unauthorized", { status: 401 });
        }
      }

      let update: TgUpdate;
      try {
        update = (await request.json()) as TgUpdate;
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }

      const { storage, engine } = this.ensureRuntime();
      // Auto-upgrade webhook allowed_updates & bot commands once after deploy (no manual /setup needed)
      const { sig: expectedSig } = this.buildWebhookSig(url.origin);
      if (storage.getMeta("webhook_sig") !== expectedSig) {
        try {
          await this.ensureWebhookSetup(url.origin, false);
        } catch (err) {
          console.error("Lazy webhook auto-upgrade failed (non-fatal):", err);
        }
      }

      // A deployment or exhausted alarm retries can leave a persisted job without a timer.
      if (await this.ctx.storage.getAlarm() === null) {
        const job = storage.getNextJob();
        if (job) await this.ctx.storage.setAlarm(Math.max(Date.now() + 25, job.resumeAt ?? 0));
      }
      await engine.handleUpdate(update);
      return Response.json({ ok: true });
    }

    return new Response("Not Found", { status: 404 });
  }

  async alarm(): Promise<void> {
    const { storage, tg, engine } = this.ensureRuntime();
    const nextAlbumAt = await engine.flushDueAlbums();
    const nextJobDelay = await processNextJobStep(tg, storage);
    const candidates: number[] = [];
    if (nextAlbumAt !== null) {
      candidates.push(Math.max(Date.now() + 25, nextAlbumAt));
    }
    if (nextJobDelay !== null) {
      candidates.push(Date.now() + nextJobDelay);
    }
    if (candidates.length > 0) {
      const pending = await this.ctx.storage.getAlarm();
      if (pending !== null && pending > Date.now()) candidates.push(pending);
      await this.ctx.storage.setAlarm(Math.min(...candidates));
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const webhookPath = normalizeWebhookPath(env.WEBHOOK_PATH);

    // Quick secret check at the edge before waking Durable Object on invalid webhook calls
    if (request.method === "POST" && url.pathname === webhookPath) {
      const expectedSecret = (env.WEBHOOK_SECRET || "").trim();
      if (expectedSecret) {
        const provided = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
        if (provided !== expectedSecret) {
          return new Response("Unauthorized", { status: 401 });
        }
      }
    }

    const id = env.EMOJI_BOT_CONTAINER.idFromName("primary");
    const stub = env.EMOJI_BOT_CONTAINER.get(id);
    return stub.fetch(request);
  },
};
