# Optional monitoring with n8n

StreamTurn runs without n8n. The offline generator creates one inactive workflow. It does not install software, contact a server or send a message.

## Set up the monitor

Use a private n8n instance with Data Table support on the same Ubuntu host and network namespace as StreamTurn. The workflow reads `http://127.0.0.1:17842/status` once a minute. A container with isolated networking cannot reach the host through that address. Keep the dashboard private. If your n8n network rules block local requests, allow only the required loopback destination.

1. From the project root, choose **one** command.
   - For local alerts, run `node extras/generate.mjs`.
   - For private Telegram alerts, start a private chat with your bot, then run `node extras/generate.mjs --telegram`. Enter the positive numeric chat ID at the prompt. Never enter a bot token there.
2. In n8n, import `extras/streamturn-monitor.local.json` or `extras/streamturn-telegram.local.json`. The latter contains your chat ID. Keep it private. The generator refuses to overwrite an existing file.
3. For Telegram, open **Notify private chat**, check the destination and select a Telegram API credential. Enter your bot token only in n8n’s credential editor. The generator cannot verify who owns the chat.
4. Review the workflow and publish it when ready. Keep one copy active to avoid duplicate alerts. Unpublish it to stop polling.

## Inspect results

The first scheduled run initializes a local Data Table silently. In the n8n project, open the table named by the generator. Check that the cycle counter in `snapshot` increases. The `latest` and `recorded` columns retain the last alert and its UTC timestamp, including in Telegram mode. Restrict access to this project. The table persists after unpublishing.

The monitor reports service and browser problems, persistent player issues, recoveries, high resource usage and changes in the positive count of missing Twitch Gaming badges. Disabled or unmanaged slots, ordinary stream changes and demo data do not generate slot alerts. The workflow saves state before delivery to avoid repeated messages. A failed Telegram delivery is not retried automatically. If n8n itself stops, it cannot issue alerts.

When Kick Discover finds no live stream in the selected category or across Kick, two separate failed checks trigger one alert. The monitor reports recovery when playback resumes. An empty list with Discover off does not trigger a new alert. To get the specific Kick message after upgrading, generate and import a new workflow, then replace the old one. Keep only one copy active.

Run `node --test extras/*.test.mjs` for offline checks. The workflow skips manual and test executions. There is no test message.
