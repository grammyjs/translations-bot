import { verify } from "@octokit/webhooks-methods";

export async function verifyGitHubWebhook(request: Request, secret: string) {
  const id = request.headers.get("X-GitHub-Delivery");
  const signature = request.headers.get("X-Hub-Signature-256");
  if (!id || !signature) return { id, verified: false };
  try {
    const verified = await verify(
      secret,
      await request.clone().text(),
      signature,
    );
    return { id, verified };
  } catch {
    return { id, verified: false };
  }
}
