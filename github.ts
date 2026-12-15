import { Bot, GrammyError } from "grammy/web";
import type { readEnv } from "./env.ts";
import type { createDatabase } from "./db.ts";
import labelMap from "./labels.json";

export interface PullRequestEvent {
  action: string;
  repository: { full_name: string };
  label?: { name: string };
  pull_request: {
    number: number;
    html_url: string;
    additions: number;
    deletions: number;
    labels: { name: string }[];
  };
}

const labels: Record<string, string> = labelMap;

export function createGitHubHandler(
  env: ReturnType<typeof readEnv>,
  db: ReturnType<typeof createDatabase>,
) {
  const bot = new Bot(env.BOT_TOKEN);
  async function editMessageText(
    ...args: Parameters<typeof bot.api.editMessageText>
  ) {
    try {
      await bot.api.editMessageText(...args);
    } catch (error) {
      if (!(
        error instanceof GrammyError &&
        error.error_code === 400 &&
        error.description.includes("message is not modified")
      ))
        throw error;
    }
  }
  const labelsInverse = Object.fromEntries(
    Object.entries(labels).map(([k, v]) => [v, k]),
  );
  const labelNames = Object.keys(labelsInverse);

  function getUpdatedText(text: string, currLabels: string[]) {
    const labelsInText = text
      .split("\n")
      .slice(1)
      .filter((v) => v)
      .filter((v) => v.startsWith("·"))
      .map((v) => v.split(/\s/)[1]);
    for (const label of labelsInText) {
      if (!currLabels.includes(labels[label])) {
        labelsInText.splice(labelsInText.indexOf(label), 1);
      }
    }
    for (const label of currLabels) {
      if (!labelsInText.includes(labelsInverse[label])) {
        labelsInText.push(labelsInverse[label]);
      }
    }
    return (
      text.split("\n")[0] +
      "\n\n" +
      labelsInText
        .filter((v) => v)
        .map((v) => `· ${v}`)
        .join("\n")
    );
  }

  const other = { parse_mode: "MarkdownV2" as const };

  async function updateLabels(payload: PullRequestEvent) {
    if (labelNames.includes(payload.label!.name)) {
      const notification = await db.getNotification(
        payload.pull_request.number,
      );
      if (notification) {
        const updatedText = getUpdatedText(
          notification.text,
          payload.pull_request.labels.map((v: { name: string }) => v.name),
        );
        if (updatedText != notification.text) {
          await editMessageText(
            env.CHAT_ID,
            notification.messageId,
            updatedText,
            other,
          );
          await db.updateNotification(notification.messageId, updatedText);
        }
      }
    }
  }

  async function handleGitHub(payload: PullRequestEvent): Promise<Response> {
    if (payload.repository.full_name == "grammyjs/website") {
      switch (payload.action) {
        case "labeled": {
          switch (payload.label!.name) {
            case "ready for translation": {
              const text = `[\\#${payload.pull_request.number}](${payload.pull_request.html_url}) with ${payload.pull_request.additions} addition${
                payload.pull_request.additions != 1 ? "s" : ""
              } and ${payload.pull_request.deletions} deletion${
                payload.pull_request.deletions != 1 ? "s" : ""
              } is ready for translation\\.`;
              const notification = await db.getNotification(
                payload.pull_request.number,
              );
              if (notification) {
                await editMessageText(
                  env.CHAT_ID,
                  notification.messageId,
                  text,
                  other,
                );
                await db.updateNotification(notification.messageId, text);
                await bot.api.pinChatMessage(
                  env.CHAT_ID,
                  notification.messageId,
                );
              } else {
                const notification = await bot.api.sendMessage(
                  env.CHAT_ID,
                  text,
                  other,
                );
                await db.createNotification(
                  payload.pull_request.number,
                  notification.message_id,
                  text,
                );
                await bot.api.pinChatMessage(
                  env.CHAT_ID,
                  notification.message_id,
                );
              }
              break;
            }
            default: {
              await updateLabels(payload);
            }
          }
          break;
        }
        case "unlabeled": {
          switch (payload.label!.name) {
            case "ready for translation": {
              const notification = await db.getNotification(
                payload.pull_request.number,
              );
              if (notification) {
                await editMessageText(
                  env.CHAT_ID,
                  notification.messageId,
                  `~${notification.text}~`,
                  other,
                );
              }
              break;
            }
            default: {
              await updateLabels(payload);
            }
          }
          break;
        }
        case "closed": {
          if (payload.pull_request) {
            const notification = await db.getNotification(
              payload.pull_request.number,
            );
            if (notification) {
              await editMessageText(
                env.CHAT_ID,
                notification.messageId,
                `__${notification.text}__`,
                other,
              );
              await bot.api.unpinChatMessage(
                env.CHAT_ID,
                notification.messageId,
              );
              await db.deleteNotification(payload.pull_request.number);
            }
          }
          break;
        }
      }
    }
    return new Response(null, { status: 200 });
  }

  return handleGitHub;
}
