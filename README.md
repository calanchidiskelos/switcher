# StreamTurn

Manage two Twitch streams and one Kick stream from a local dashboard in your open Chrome window. Give each stream its own list of favorite channels, then choose what happens when nobody on the list is live.

[**Download for Linux x86-64**](https://github.com/calanchidiskelos/switcher/releases/latest/download/streamturn-linux-x64.tar.gz) · [SHA-256 checksum](https://github.com/calanchidiskelos/switcher/releases/latest/download/streamturn-linux-x64.tar.gz.sha256) · [Release notes](https://github.com/calanchidiskelos/switcher/releases/latest)

![StreamTurn in preview mode with three simulated streams, Twitch Gaming, system resources and recent activity](docs/preview.jpg)

## Before you install

- Use an **x86-64 Ubuntu desktop** or a **Linux VPS with a running graphical desktop** and a systemd user session. On a VPS, open the desktop through your remote desktop client. An SSH-only session cannot display Chrome's approval prompt.
- Install a current [Google Chrome](https://www.google.com/chrome/) build with [remote debugging for an open session](https://developer.chrome.com/blog/chrome-devtools-mcp-debug-your-browser-session). Use your regular desktop account.
- You need your own developer application for each platform you use. You can connect just Twitch or just Kick. Channel lists start empty.
- Use a trusted, single-user machine. **Approving Chrome control gives the local program access to the whole browser session**, including other tabs, cookies and saved site data. See [Privacy and permissions](#privacy-and-permissions) before connecting.

## Install on Ubuntu

Download both files above to the same folder and open a terminal there. Check the archive before extracting it. Continue only if the result is `OK`.

```bash
sha256sum -c streamturn-linux-x64.tar.gz.sha256
```

```bash
tar -xzf streamturn-linux-x64.tar.gz
cd streamturn
bash install.sh
```

Run the installer **without sudo**. It needs Bash, curl, tar, xz, sha256sum and internet access. It downloads a pinned Node.js runtime and Playwright Core, verifies the downloads, and runs tests in a temporary directory. It installs a user service and an Applications shortcut. You do not need a browser extension, a domain or a public port.

## Start your first session

1. **Open the dashboard.** In your existing Chrome window, sign in to the services you want to use. Open [the local dashboard](http://127.0.0.1:17842/) in exactly one tab. You can also launch **StreamTurn** from Applications.
2. **Connect a platform.** Go to **Connections** and follow the instructions below. The platform connection finds live channels. Chrome plays them using your existing sign-in.
3. **Choose channels.** On **Streams**, click **Manage channels**. Enter one channel name per line, favorite first, without a URL or `@`. Save your changes. Disable any slots you do not want before starting. Twitch Discover is on by default, so an empty Twitch list can play a random stream.
4. **Allow local control.** Open `chrome://inspect/#remote-debugging` in a separate tab and enable remote debugging. Return to the dashboard. Choose **Visible tabs** for an easy first check or **Panel only** for experimental background playback.
5. Click **Start**, then **Request access**. Approve only the Chrome prompt you just requested, within 85 seconds. Keep Chrome, the dashboard and your desktop session open. Check **Activity** for channel changes and playback issues.
6. Click **Stop** to disconnect. Closing or navigating away from the dashboard also ends the session. Turn remote debugging off in Chrome when finished. After a restart, reopen the dashboard and approve a new session.

### Twitch

Register a **Public** application in the [Twitch developer console](https://dev.twitch.tv/console/apps). In **Connections**, enter the **Client ID** and click **Connect Twitch**. Follow the [device authorization](https://dev.twitch.tv/docs/authentication/getting-tokens-oauth/#device-code-grant-flow) instructions at [twitch.tv/activate](https://www.twitch.tv/activate). Check the app name and account before approving. Keep the device code private. Both Twitch slots share this connection.

### Kick

Create an application in [Kick developer settings](https://kick.com/settings/developer). Enter its **Client ID** and **Client secret** in the local **Connections** form, then click **Connect Kick**. Add at least one channel or enable Discover and enter the exact category name.

## How channels are selected

| Order | Twitch | Kick |
| --- | --- | --- |
| 1 | First available channel on this slot's priority list | First live channel on the priority list |
| 2 | With Discover enabled, a stream offering a missing Twitch Gaming badge or emote for watch time | With Discover enabled, a stream in your category with an unclaimed watch-time Drop |
| 3 | An available channel from the other enabled Twitch list | Another live stream in your category, even without Drops |
| 4 | With Discover enabled, a random live stream that may have no Drops | A live stream from any category on Kick |

The Twitch slots avoid playing the same channel. Turn off **Discover streams** to use lists only. The default check interval is 60 seconds. In random Twitch Discover, a confirmed player error #3 or exhausted recovery attempts pause that channel for both slots for one hour.

### Twitch content prompts

If a visible Twitch content prompt blocks the video for 30 seconds, StreamTurn leaves the prompt unanswered and looks for another stream. Both Twitch slots skip the blocked channel for one hour, including after a restart. Your saved lists stay the same. A prompt over a video that keeps advancing does not trigger a switch.

With Discover off, StreamTurn checks only your lists. If no other channel is eligible, the slot waits and tries again on the normal schedule. **Activity** records the skip and shows when playback actually resumes. Sign-in requests and Chrome access still need your attention.

### Kick Discover

StreamTurn checks the category you entered and your signed-in [Kick campaigns](https://kick.com/drops/campaigns). It gives priority to watch-time Drops it can verify as unclaimed. It reads English and Italian campaign labels and leaves all claims to you. If a Drop is already claimed or its status is unclear, the channel can still play as a regular stream. The dashboard shows **Category** for this selection and **Random Discover** for a stream from the wider directory.

Reaching 100% watch time alone does not confirm a claim. StreamTurn checks the claim label next to each reward. If a stream ends but still appears in the directory, a direct offline check takes priority. The stream can return once Kick reports it live again.

If both searches come up empty, StreamTurn shows an error and tries again on the next check. The optional [n8n monitor](extras/README.md) reports a persistent failure after two separate checks.

### Automatic recovery on Kick

In **Panel only**, StreamTurn checks the player every ten seconds. If a Kick video was playing and stays paused for 60 seconds, StreamTurn asks it to resume. After another minute of the same pause, it can reload just that Kick page. The player gets up to three recovery attempts in 15 minutes on the same page and channel, including reloads.

**Activity** records the request, then confirms recovery once the video clock advances. A site prompt still needs your attention. To pause a Kick stream yourself, use **Visible tabs**. Pauses on Twitch also stay under your control.

### Video quality

StreamTurn prefers **360p** for each Twitch and Kick stream to reduce bandwidth and processing load. It checks again after a channel change and leaves a video already playing at 360p alone. If 360p is missing, it tries the closest lower resolution, then the lowest available if every option is higher.

**Video quality** shows the actual video height during playback. A dash means no reading is available. If a player hides its controls or changes its menu, the current quality may stay in use. The setting applies to streams managed by StreamTurn. The platform may remember your selection in Chrome.

### Twitch Gaming badges and emotes

When a Twitch slot needs Discover, StreamTurn checks [active campaigns](https://www.twitch.tv/drops/campaigns) published by **Twitch Gaming**. It looks for Twitch chat badges and emotes earned by watching. It skips in-game items, purchases, subscriptions, gifts and offers that require extra actions. It checks each offer separately when Twitch groups several offers under one game.

The dashboard shows separate badge and emote counts. It compares reward names with your signed-in [Twitch inventory](https://www.twitch.tv/drops/inventory). Once watch time reaches 100%, Discover can move on. A reward counts as claimed only once it appears in the claimed section. If a claim is required, use **Inventory** to complete it yourself. StreamTurn never presses a Drop claim button. Optional Telegram alerts for missing badges still count badges only.

Detection depends on the English or Italian labels Twitch displays. Ambiguous offers may be skipped and rewards with identical names may be confused. Twitch controls progress and credit. StreamTurn cannot guarantee a reward or simultaneous credit across streams. Channel point bonuses and optional Twitch cookie settings remain separate, opt-in features. Follow the rules of the platforms you use.

## Privacy and permissions

- The dashboard listens on `127.0.0.1:17842` and trusts local processes. Other users or applications on the same host could access it. Never forward the port or expose it through a public proxy.
- Chrome control starts after your request. StreamTurn uses the window containing the dashboard and creates its own playback pages. It does not create a Chrome profile or bundle any browser data. Site prompts may need manual action in **Visible tabs**.
- Configuration, OAuth tokens, Kick credentials and temporary Discover exclusions are stored **unencrypted** in `~/.local/share/streamturn/`. The directory is private to your user (700), with files restricted to the owner (600). Keep it out of version control and support attachments. **Forget** removes local credentials. Revoke the app on the platform if needed.
- The hourly system check samples CPU, RAM and disk space. Cleanup only targets verified, stale StreamTurn configuration drafts older than seven days. It leaves browser storage alone.
- The local `/status` endpoint includes activity and channel names. [Optional n8n and Telegram alerts](extras/README.md) require separate setup. From the extracted directory you can run `~/.local/opt/streamturn/runtime/bin/node extras/generate.mjs` to generate an inactive local monitor. No messaging credentials are included.
- The monitor groups consecutive Twitch skips and reports whether playback resumed or no alternative was available. If Telegram does not confirm delivery, the workflow retries with a summary of outstanding alerts and recoveries. It includes the cause of player issues and hides channel names by default. To include public names, add `--include-channels` when generating the workflow. For an existing monitor, [regenerate and replace the workflow](extras/README.md#upgrade-the-monitor).

## Maintenance and troubleshooting

| Symptom | What to try |
| --- | --- |
| Dashboard unavailable | Run `systemctl --user status streamturn.service` in the desktop session. Start it with `systemctl --user start streamturn.service`. |
| No Chrome prompt | Check that remote debugging is enabled and exactly one tab is open at `http://127.0.0.1:17842/`. Confirm that Chrome and the service run under the same desktop user. |
| Background pages unavailable or a confirmation is needed | Stop, choose **Visible tabs**, reconnect and complete any sign-in or confirmation yourself. |
| No stream selected | Check **Connections** and **Activity**, then verify the slot is enabled and has a live channel or applicable Discover settings. |

**Update** by stopping playback, extracting a new verified release into a fresh folder and running `bash install.sh` again. The installer preserves local settings. To disable the service, run `systemctl --user disable --now streamturn.service`. The app lives in `~/.local/opt/streamturn/`, the user unit in `~/.config/systemd/user/streamturn.service` and the shortcut in `~/.local/share/applications/streamturn.desktop`.

## Preview and tests

From the extracted folder, use Node.js 24.24.0 to run `node app.mjs --demo` and open [the preview](http://127.0.0.1:17843/). Preview mode simulates connections and streams in memory. Press Ctrl+C in the terminal to end it.

Run `bash install.sh --check` on Linux x86-64 to check the pinned runtime and dependencies and run the test suites without installing a service. With Node.js available, `npm test` runs the offline tests directly.

The adapted Twitch and Kick components retain their [Twitch](LICENSE-twitch.txt) and [Kick](LICENSE-kick.txt) license notices. StreamTurn is an independent project.
