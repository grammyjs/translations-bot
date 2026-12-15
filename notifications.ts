import { DurableObject } from "cloudflare:workers";
import { createDatabase } from "./db.ts";
import { readEnv, type Env } from "./env.ts";
import { createGitHubHandler, type PullRequestEvent } from "./github.ts";

export class Notifications extends DurableObject<Env> {
  private readonly db: ReturnType<typeof createDatabase>;
  private readonly handleGitHub: ReturnType<typeof createGitHubHandler>;
  private pending: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = createDatabase(ctx.storage.sql);
    this.handleGitHub = createGitHubHandler(readEnv(env), this.db);
  }

  fetch(request: Request): Promise<Response> {
    // Serialize the whole event, including Telegram I/O. Storage input gates
    // alone do not prevent another request interleaving during a fetch.
    const result = this.pending.then(() => this.process(request));
    this.pending = result.catch(() => {});
    return result;
  }

  private async process(request: Request): Promise<Response> {
    const delivery = request.headers.get("X-GitHub-Delivery");
    if (request.method !== "POST" || !delivery) {
      return new Response("Invalid delivery", { status: 400 });
    }
    if (this.db.hasDelivery(delivery))
      return new Response(null, { status: 200 });
    const payload = await request.json<PullRequestEvent>();
    await this.handleGitHub(payload);
    this.db.completeDelivery(delivery);
    return new Response(null, { status: 200 });
  }
}
