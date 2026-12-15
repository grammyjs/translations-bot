import { cleanEnv, num, str, url } from "envalid";

export interface Env {
  SECRET: string;
  CHAT_ID: string;
  BASE_URL: string;
  BOT_TOKEN: string;
  NOTIFICATIONS: DurableObjectNamespace;
  REPOSITORY_API_URL: string;
  REPOSITORY_CLONE_URL: string;
  PATCH_PUSHER_API_URL: string;
}

export function readEnv(bindings: Env) {
  return cleanEnv(
    bindings,
    {
      SECRET: str(),
      CHAT_ID: num(),
      BASE_URL: url(),
      BOT_TOKEN: str(),
      REPOSITORY_API_URL: url(),
      REPOSITORY_CLONE_URL: url(),
      PATCH_PUSHER_API_URL: url(),
    },
    {
      reporter: ({ errors }) => {
        const invalid = Object.keys(errors);
        if (invalid.length)
          throw new Error(
            `Invalid environment variables: ${invalid.join(", ")}`,
          );
      },
    },
  );
}
