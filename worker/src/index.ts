/**
 * Cloudflare Worker + Durable Object Container entrypoint for Telegram Emoji Studio Bot.
 *
 * Routes Telegram webhook POST requests into a single warm Python container instance
 * running `bot.main` in Webhook mode on port 8080.
 */

import { DurableObject } from "cloudflare:workers";

interface Env {
  EMOJI_BOT_CONTAINER: DurableObjectNamespace<EmojiBotContainer>;
  BOT_TOKEN: string;
  WEBHOOK_SECRET?: string;
  BRAND_NAME?: string;
  WEBHOOK_PATH?: string;
}

const PORT = 8080;
const INACTIVITY_TIMEOUT_MS = 10 * 60 * 1000; // Keep warm for 10 min after last Telegram update

export class EmojiBotContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;
  private monitoring: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(() =>
        container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS),
      );
      this.observeExit();
    }
  }

  async fetch(request: Request): Promise<Response> {
    const publicOrigin = new URL(request.url).origin;
    this.starting ??= this.startAndWaitForPort(publicOrigin).finally(() => {
      this.starting = undefined;
    });
    await this.starting;

    const url = new URL(request.url);
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return this.ctx.container!.getTcpPort(PORT).fetch(forwarded);
  }

  private async startAndWaitForPort(publicOrigin: string): Promise<void> {
    const container = this.ctx.container!;
    if (!container.running) {
      container.start({
        image: container.images.base,
        instance: "basic",
        enableInternet: true,
        env: {
          BOT_TOKEN: this.env.BOT_TOKEN,
          WEBHOOK_URL: publicOrigin,
          WEBHOOK_PATH: this.env.WEBHOOK_PATH ?? "/webhook",
          WEBHOOK_SECRET: this.env.WEBHOOK_SECRET ?? "",
          BRAND_NAME: this.env.BRAND_NAME ?? "EmojiStudio",
          PORT: String(PORT),
        },
      });
    }
    this.observeExit();
    await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);

    const port = container.getTcpPort(PORT);
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        const res = await port.fetch("http://container/health", {
          signal: AbortSignal.timeout(1000),
        });
        await res.body?.cancel();
        if (res.ok) return;
      } catch {
        // Container still starting up
      }
      await scheduler.wait(200);
    }
    throw new Error("EmojiBot container did not become ready on port 8080");
  }

  private observeExit(): void {
    if (this.monitoring) return;
    this.monitoring = this.ctx
      .container!.monitor()
      .then(() => console.log("EmojiBot container stopped cleanly"))
      .catch((err: unknown) => console.error("EmojiBot container exited with error:", err))
      .finally(() => {
        this.monitoring = undefined;
      });
    this.ctx.waitUntil(this.monitoring);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    // Route all updates to a single named container instance so FSM & cache stay consistent
    const stub = env.EMOJI_BOT_CONTAINER.getByName("primary");
    return stub.fetch(request);
  },
};
