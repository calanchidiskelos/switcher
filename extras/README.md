# Optional monitoring with n8n

StreamTurn runs without n8n. The offline generator creates one inactive workflow. It does not install software, contact a server or send a message.

## Set up the monitor

Use a private n8n instance with Data Table support on the same Ubuntu host and network namespace as StreamTurn. The workflow reads `http://127.0.0.1:17842/status` once a minute. A container with isolated networking cannot reach the host through that address. Keep the dashboard private. If your n8n network rules block local requests, allow only the required loopback destination.

1. From the project root, choose **one** command.
   - For local alerts, run `node extras/generate.mjs`.
   - For private Telegram alerts, start a private chat with your bot, then run `node extras/generate.mjs --telegram`. Enter the positive numeric chat ID at the prompt. Never enter a bot token there.
   - Both commands hide channel names by default. To include public channel names in alerts, append `--include-channels` to your chosen command. For example, `node extras/generate.mjs --telegram --include-channels` includes the affected channel and, when available, the replacement. These names can appear in the local table's latest alert and in the destination chat.
2. In n8n, import `extras/streamturn-monitor.local.json` or `extras/streamturn-telegram.local.json`. The latter contains your chat ID. Keep it private. The generator refuses to overwrite an existing file.
3. For Telegram, open **Notify private chat**, check the destination and select a Telegram API credential. Enter your bot token only in n8n’s credential editor. The generator cannot verify who owns the chat.
4. Review the workflow and publish it when ready. Keep one copy active to avoid duplicate alerts. Unpublish it to stop polling.

## Inspect results

The first scheduled run initializes a local Data Table silently. In the n8n project, open the table named by the generator. Check that the cycle counter in `snapshot` increases. The `latest` and `recorded` columns retain the last alert and its UTC timestamp, including in Telegram mode. Restrict access to this project. The table persists after unpublishing.

The monitor reports service and browser problems, persistent player issues, recoveries, high resource usage and changes in the positive count of missing Twitch Gaming badges. Disabled or unmanaged slots, ordinary stream changes and demo data do not generate slot alerts. If n8n itself stops, it cannot issue alerts.

When a Twitch content prompt blocks playback, StreamTurn skips that channel for one hour. The monitor groups consecutive skips and reports whether video resumed or no other eligible stream was available. If the search is still running after three minutes, the monitor reports that too. Selecting a replacement alone does not count as playback. The monitor ignores skips from before its first poll. StreamTurn keeps recent skip events in local status for ten minutes, so a longer monitoring outage can miss updates.

When Kick Discover finds no live stream in the selected category or across Kick, two separate failed checks trigger one alert. An empty list with Discover off does not trigger a new alert. Three separate checks of a paused video trigger a pause alert. In **Panel only**, StreamTurn can try to resume Kick before this threshold. The monitor waits for measured playback before reporting that a stream has resumed.

## Telegram delivery and retries

The Telegram workflow saves pending changes before it sends an alert. If Telegram does not confirm delivery, the monitor keeps checking StreamTurn and retries after 1, 2, 4 and 8 polling cycles, then every 15 cycles. Retries summarize the cause and whether the problem has cleared. With `--include-channels`, a summary can also name the affected channel and the channel now playing. Names are hidden by default.

The workflow clears the pending delivery after a successful receipt. The table still retains the latest alert and its timestamp. A lost receipt can cause a repeat alert even when the original message reached your chat. Local-only workflows have no Telegram queue.

## Upgrade the monitor

The workflow embeds its own alert rules. After updating StreamTurn, move any previously generated JSON file to a private location, then generate and import a new workflow. Review the destination and select the Telegram credential again if needed. Unpublish the old workflow before publishing its replacement. The new workflow starts with a separate table and a silent first poll.

Run `node --test extras/*.test.mjs` for offline checks. The workflow skips manual and test executions. There is no test message.
