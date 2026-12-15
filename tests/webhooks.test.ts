import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import worker from "../worker.ts";
import { verifyGitHubWebhook } from "../utils.ts";
import type { Env } from "../env.ts";

const env: Env = {
  SECRET: "test-secret",
  CHAT_ID: "-100123",
  BASE_URL: "https://bot.example.com",
  BOT_TOKEN: "123:test-token",
  NOTIFICATIONS: {
    idFromName() {
      throw new Error("Unexpected Durable Object access");
    },
  } as unknown as DurableObjectNamespace,
  REPOSITORY_API_URL: "https://api.github.com/repos/grammyjs/website/",
  REPOSITORY_CLONE_URL: "https://github.com/grammyjs/website.git",
  PATCH_PUSHER_API_URL: "https://patch.example.com",
};
function signedRequest(body: string, event = "pull_request") {
  const signature = createHmac("sha256", env.SECRET).update(body).digest("hex");
  return new Request(env.BASE_URL, {
    method: "POST",
    headers: {
      "X-GitHub-Delivery": "delivery-id",
      "X-Hub-Signature-256": `sha256=${signature}`,
      "X-GitHub-Event": event,
      "Content-Type": "application/json",
    },
    body,
  });
}

test("signature verification preserves the body for the handler", async () => {
  const body = JSON.stringify({ action: "closed" });
  const request = signedRequest(body);
  assert.equal((await verifyGitHubWebhook(request, env.SECRET)).verified, true);
  assert.equal(await request.text(), body);
  assert.equal(
    (await verifyGitHubWebhook(signedRequest(body), "wrong")).verified,
    false,
  );
});

test("unsigned requests redirect without accessing a Durable Object", async () => {
  const response = await worker.fetch(
    new Request(env.BASE_URL, { method: "POST", body: "{}" }),
    env,
  );
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), "https://grammy.dev/");
});

test("GitHub ping and unrelated repositories are acknowledged", async () => {
  assert.equal(
    (await worker.fetch(signedRequest("{}", "ping"), env)).status,
    200,
  );
  assert.equal(
    (
      await worker.fetch(
        signedRequest(
          JSON.stringify({ repository: { full_name: "other/repo" } }),
        ),
        env,
      )
    ).status,
    200,
  );
});

test("signed malformed JSON returns 400", async () => {
  assert.equal((await worker.fetch(signedRequest("{"), env)).status, 400);
});

test("file proxy decodes the path and preserves upstream responses", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    assert.equal(
      input,
      "https://api.telegram.org/file/bot123:test-token/documents/file.patch",
    );
    return new Response("patch contents", {
      status: 206,
      headers: { "content-type": "text/plain" },
    });
  };
  try {
    const response = await worker.fetch(
      new Request(`${env.BASE_URL}/file/documents%2Ffile.patch`),
      env,
    );
    assert.equal(response.status, 206);
    assert.equal(await response.text(), "patch contents");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Telegram webhook runs the apply command through grammY", async () => {
  const originalFetch = globalThis.fetch;
  const methods: string[] = [];
  globalThis.fetch = async (input, init) => {
    const method = String(input).split("/").at(-1)!;
    methods.push(method);
    if (method === "getMe") {
      return Response.json({
        ok: true,
        result: {
          id: 123,
          is_bot: true,
          first_name: "Test",
          username: "test_bot",
        },
      });
    }
    assert.equal(method, "sendMessage");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.text, "Specify a branch name as an argument.");
    return Response.json({ ok: true, result: { message_id: 10 } });
  };
  try {
    const response = await worker.fetch(
      new Request(`${env.BASE_URL}/${env.BOT_TOKEN}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          update_id: 123,
          message: {
            message_id: 1,
            date: 0,
            chat: { id: -100123, type: "supergroup" },
            from: { id: 456, is_bot: false, first_name: "User" },
            text: "/apply",
            entities: [{ type: "bot_command", offset: 0, length: 6 }],
          },
        }),
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(methods, ["getMe", "sendMessage"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
