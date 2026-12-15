This is a bot used internally to notify grammY documentation translators when there is a PR ready for translation, along with some other capabilities to help the process.
Refer to the [Translation Guide](https://github.com/grammyjs/website/blob/main/TRANSLATING.md) for more information about grammY documentation translations.

The bot uses Node.js/npm tooling and runs on Cloudflare Workers with grammY's
webhook adapter. A SQLite-backed Durable Object stores notification IDs and text.
No external database is required.

## Development

Use Node.js 24 LTS and npm:

```sh
npm ci
cp .dev.vars.example .dev.vars
# Fill in .dev.vars with your configuration.
npm run dev
```

`npm run check` checks TypeScript, `npm test` builds and runs webhook and local
Durable Object integration tests, and
`npm run build` bundles the Worker without deploying it. Local secrets in
`.dev.vars` are ignored by git. `REPOSITORY_API_URL` must end with `/`.

Telegram sends updates to `BASE_URL/BOT_TOKEN` (substitute the actual values).
Register that URL using Telegram's `setWebhook` API after deployment. Local
webhook testing needs a publicly reachable HTTPS tunnel and a separate test bot;
there is no long-polling mode. Set `BASE_URL` to the tunnel URL for local testing.
The `/file/:path` endpoint continues to proxy Telegram files for the patch pusher.

## Deployment

1. Run `npx wrangler login` and set your Worker name in `wrangler.jsonc`.
2. Configure each variable listed in `.dev.vars.example` with
   `npx wrangler secret put VARIABLE_NAME`. Local `.dev.vars` values are not
   uploaded automatically. Set `BASE_URL` to the deployed Worker's HTTPS URL.
3. Run `npm run deploy` and register the Telegram webhook above.
4. Point the GitHub repository webhook at the Worker root URL, select JSON
   payloads and pull request events, and use `SECRET` as its webhook secret.

The GitHub Actions workflow deploys pushes to `main` in the `grammyjs`
organization. Add `CLOUDFLARE_API_TOKEN` (with Workers deployment access) and
`CLOUDFLARE_ACCOUNT_ID` as repository Actions secrets. Configure the Worker
secrets before the first automated deployment.

## Notification storage

The `NOTIFICATIONS` binding routes verified GitHub pull request events to one
`Notifications` Durable Object per repository. Its SQLite tables are created
automatically; the `v1` Wrangler migration provisions the SQLite-backed class
on first deployment. Keep that migration in the configuration for future deploys.
This storage backend is available on the Workers Free plan.

The object serializes events, including Telegram API calls, and remembers
completed GitHub delivery IDs for 30 days to suppress retries. Notification IDs
are saved before pinning so a failed pin can be retried without sending another
message. Telegram calls and SQLite writes cannot be committed atomically: a
crash immediately after sending a message but before saving its ID can still
cause a duplicate on retry. Failed events are not marked complete and can be redelivered from GitHub.

Local development persists state under `.wrangler/`, separately from production.
The integration tests use temporary SQLite storage and mocked Telegram responses.

## Switching an existing deployment

The new Durable Object starts with empty storage. Existing notification records
are not imported automatically, so previously sent messages will no longer be
tracked. Switch when there are no active translation notifications, or arrange
a one-time import of their PR numbers, Telegram message IDs, and text before
cutover. Stop the old deployment when switching webhook URLs so only the new
Worker processes events. Remove the obsolete database connection secret from
the deployed Worker's settings; it is no longer read by this application.
