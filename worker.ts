import { Bot, webhookCallback } from "grammy/web";
import { readEnv, type Env } from "./env.ts";
import { verifyGitHubWebhook } from "./utils.ts";
import type { PullRequestEvent } from "./github.ts";

function createApp(env: ReturnType<typeof readEnv>, bindings: Env) {
  const bot = new Bot(env.BOT_TOKEN);

  async function applyFile(branch: string, filePath: string) {
    const formData = new FormData();
    formData.set("repository", env.REPOSITORY_CLONE_URL);
    formData.set("branch", branch);
    formData.set(
      "url",
      new URL(`/file/${encodeURIComponent(filePath)}`, env.BASE_URL).href,
    );
    const res = await fetch(env.PATCH_PUSHER_API_URL, {
      method: "POST",
      body: formData,
    });
    if (res.status != 200) {
      throw new Error("Failed to submit the patch.");
    }
  }

  bot
    .chatType(["group", "supergroup"])
    .filter((ctx) => ctx.chat.id == env.CHAT_ID)
    .on("message:document", async (ctx) => {
      if (!ctx.message.document.file_name?.endsWith(".patch")) {
        return;
      }
      const repliedMessage = ctx.message.reply_to_message;
      if (!repliedMessage || !(repliedMessage.from?.id == ctx.me.id)) {
        return;
      }
      const entity = repliedMessage.entities?.[0];
      if (!entity || entity.type != "text_link") {
        return;
      }
      const prNumber = Number(
        repliedMessage.text?.slice(entity.offset + 1, entity.length),
      );
      if (!prNumber) {
        return;
      }
      let branch = "";
      const res = await fetch(
        new URL(`pulls/${prNumber}`, env.REPOSITORY_API_URL),
        {
          headers: {
            "User-Agent": "grammy-translations-bot",
            Accept: "application/vnd.github+json",
          },
        },
      );
      if (res.status != 200) {
        await ctx.reply("Failed to fetch PR.");
        return;
      }
      branch =
        ((await res.json()) as { head?: { ref?: string } }).head?.ref ?? "";
      if (!branch) {
        await ctx.reply("Could not resolve PR branch.");
        return;
      }
      const { file_path } = await ctx.getFile();
      if (!file_path) {
        await ctx.reply("Could not resolve file path.");
        return;
      }
      try {
        await applyFile(branch, file_path);
        await ctx.reply("Patch submitted.");
      } catch (err) {
        await ctx.reply(err instanceof Error ? err.message : String(err));
      }
    });

  bot.command("apply", async (ctx) => {
    const branch = ctx.match;
    if (!branch) {
      await ctx.reply("Specify a branch name as an argument.");
      return;
    }
    const document = ctx.msg.reply_to_message?.document;
    if (!document) {
      await ctx.reply("Reply a patch file.");
      return;
    }
    if (!document.file_name?.endsWith(".patch")) {
      await ctx.reply("The replied file does not have a .patch extension.");
      return;
    }
    const { file_path } = await ctx.api.getFile(document.file_id);
    if (!file_path) {
      await ctx.reply("Could not resolve file path.");
      return;
    }
    try {
      await applyFile(branch, file_path);
      await ctx.reply("Patch submitted.");
    } catch (err) {
      await ctx.reply(err instanceof Error ? err.message : String(err));
    }
  });

  return {
    async fetch(request: Request): Promise<Response> {
      const pathname = new URL(request.url).pathname;
      if (request.method === "GET" && pathname.startsWith("/file/")) {
        const filePath = decodeURIComponent(pathname.slice("/file/".length));
        return fetch(
          `https://api.telegram.org/file/bot${bot.token}/${filePath}`,
        );
      }
      if (request.method !== "POST") {
        return Response.redirect("https://grammy.dev", 302);
      }
      if (pathname === `/${bot.token}`) {
        return webhookCallback(bot, "cloudflare-mod", { onTimeout: "throw" })(
          request,
        );
      }
      const { verified } = await verifyGitHubWebhook(request, env.SECRET);
      if (!verified) return Response.redirect("https://grammy.dev", 302);
      let payload;
      try {
        payload = await request.json();
      } catch {
        return new Response("Invalid JSON", { status: 400 });
      }
      if (request.headers.get("X-GitHub-Event") !== "pull_request") {
        return new Response(null, { status: 200 });
      }
      if (
        (payload as Partial<PullRequestEvent> | null)?.repository?.full_name !==
        "grammyjs/website"
      ) {
        return new Response(null, { status: 200 });
      }
      const event = payload as PullRequestEvent;
      if (
        !event.pull_request ||
        !Number.isInteger(event.pull_request.number) ||
        (["labeled", "unlabeled"].includes(event.action) && !event.label?.name)
      ) {
        return new Response("Invalid pull request event", { status: 400 });
      }
      const id = bindings.NOTIFICATIONS.idFromName(event.repository.full_name);
      return bindings.NOTIFICATIONS.get(id).fetch(
        new Request("https://notifications.internal/", {
          method: "POST",
          headers: {
            "X-GitHub-Delivery": request.headers.get("X-GitHub-Delivery")!,
          },
          body: JSON.stringify(event),
        }),
      );
    },
  };
}

export default {
  async fetch(request: Request, bindings: Env): Promise<Response> {
    try {
      const app = createApp(readEnv(bindings), bindings);
      return await app.fetch(request);
    } catch (error) {
      console.error(error);
      return new Response("Internal Server Error", { status: 500 });
    }
  },
};
