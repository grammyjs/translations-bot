import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import type { PullRequestEvent } from "../github.ts";

const bindings = {
  SECRET: "test-secret",
  CHAT_ID: "-100123",
  BASE_URL: "https://bot.example.com",
  BOT_TOKEN: "123:test-token",
  REPOSITORY_API_URL: "https://api.github.com/repos/grammyjs/website/",
  REPOSITORY_CLONE_URL: "https://github.com/grammyjs/website.git",
  PATCH_PUSHER_API_URL: "https://patch.example.com",
};
const event: PullRequestEvent = {
  action: "labeled",
  repository: { full_name: "grammyjs/website" },
  label: { name: "ready for translation" },
  pull_request: {
    number: 42,
    html_url: "https://github.com/grammyjs/website/pull/42",
    additions: 2,
    deletions: 1,
    labels: [],
  },
};

function send(mf: Miniflare, id: string, payload = event) {
  const body = JSON.stringify(payload);
  return mf.dispatchFetch(bindings.BASE_URL, {
    method: "POST",
    redirect: "manual",
    body,
    headers: {
      "X-GitHub-Delivery": id,
      "X-GitHub-Event": "pull_request",
      "X-Hub-Signature-256": `sha256=${createHmac("sha256", bindings.SECRET).update(body).digest("hex")}`,
    },
  });
}

test("SQLite Durable Object persists, serializes, deduplicates, and recovers failed deliveries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "translations-do-"));
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  let failPin = false;
  let unchangedEdit = false;
  let nextMessageId = 100;
  const options = convertV4MiniflareOptions({
    modules: true,
    scriptPath: "dist/main.js",
    compatibilityDate: "2025-04-01",
    compatibilityFlags: ["nodejs_compat"],
    bindings,
    durableObjects: {
      NOTIFICATIONS: { className: "Notifications", useSQLite: true },
    },
    outboundService: async (request) => {
      assert.equal(new URL(request.url).hostname, "api.telegram.org");
      const method = new URL(request.url).pathname.split("/").at(-1)!;
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method, body });
      if (method === "sendMessage") {
        // Force an I/O gap so a second event can arrive while the first is active.
        await new Promise((resolve) => setTimeout(resolve, 30));
        return Response.json({
          ok: true,
          result: { message_id: nextMessageId++ },
        });
      }
      if (method === "pinChatMessage" && failPin) {
        failPin = false;
        return Response.json({
          ok: false,
          error_code: 500,
          description: "test pin failure",
        });
      }
      if (method === "editMessageText" && unchangedEdit) {
        unchangedEdit = false;
        return Response.json({
          ok: false,
          error_code: 400,
          description: "Bad Request: message is not modified",
        });
      }
      return Response.json({ ok: true, result: true });
    },
  });
  options.resourcePersistencePath = directory;
  let mf = new Miniflare(options);
  try {
    const results = await Promise.all([
      send(mf, "create"),
      send(mf, "create"),
      send(mf, "another-create"),
    ]);
    for (const response of results) assert.equal(response.status, 200);
    assert.equal(calls.filter((c) => c.method === "sendMessage").length, 1);
    assert.equal(calls.filter((c) => c.method === "pinChatMessage").length, 2);

    // Recreate the runtime to prove both notification data and delivery IDs persist.
    await mf.dispose();
    mf = new Miniflare(options);
    const before = calls.length;
    assert.equal((await send(mf, "create")).status, 200);
    assert.equal(calls.length, before);
    const labeled = {
      ...event,
      label: { name: ":cn: ZH" },
      pull_request: { ...event.pull_request, labels: [{ name: ":cn: ZH" }] },
    };
    assert.equal((await send(mf, "label", labeled)).status, 200);
    assert.equal(calls.at(-1)?.body.message_id, 100);
    assert.match(String(calls.at(-1)?.body.text), /· Chinese/);
    assert.equal(
      (
        await send(mf, "unlabel", {
          ...labeled,
          action: "unlabeled",
          pull_request: { ...event.pull_request, labels: [] },
        })
      ).status,
      200,
    );
    assert.doesNotMatch(String(calls.at(-1)?.body.text), /Chinese/);
    assert.equal(
      (await send(mf, "not-ready", { ...event, action: "unlabeled" })).status,
      200,
    );
    assert.match(String(calls.at(-1)?.body.text), /^~/);
    assert.equal(
      (await send(mf, "close", { ...event, action: "closed" })).status,
      200,
    );
    assert.equal(calls.at(-1)?.method, "unpinChatMessage");
    assert.equal((await send(mf, "after-close")).status, 200);
    assert.equal(calls.filter((c) => c.method === "sendMessage").length, 2);

    // Pin failure leaves the sent message persisted, but the delivery retryable.
    const secondPR = {
      ...event,
      pull_request: { ...event.pull_request, number: 43 },
    };
    failPin = true;
    assert.equal((await send(mf, "retry", secondPR)).status, 500);
    const sends = calls.filter((c) => c.method === "sendMessage").length;
    unchangedEdit = true;
    assert.equal((await send(mf, "retry", secondPR)).status, 200);
    assert.equal(calls.filter((c) => c.method === "sendMessage").length, sends);
    const completed = calls.length;
    assert.equal((await send(mf, "retry", secondPR)).status, 200);
    assert.equal(calls.length, completed);
  } finally {
    await mf.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
