# Usage Auto Resume

**Let Auto Resume handle the wait for usage limits to reset.**

A [Paseo](https://paseo.sh) plugin for [Oh My Pi](https://github.com/can1357/oh-my-pi) (OMP) that asks the same agent to continue unfinished work after a usage limit resets. Step away without coming back just to send “continue.”

[한국어](README.ko.md)

![Automatic resume reservations grouped by day, with extra instructions, a background agent, switches and recent activity](assets/auto-resume.png)

Actual Paseo web interface with sample reservations. Each row shows what is scheduled to continue or waiting for verification, and recent activity shows how earlier resumes ended.

- **Pick up in the same conversation.** When an Oh My Pi agent stops at a usage limit, a resume is scheduled for you.
- **See what comes next.** Check upcoming resumes across upstreams and workspaces. Reservations survive daemon and plugin restarts.
- **Adjust when you need to.** Skip a resume, move it, add instructions for it, or resume right away.

## Requirements

- **Paseo daemon and app 0.16.0 or later**, with plugins enabled in **Settings → Plugins**.
- **Oh My Pi** signed in on the daemon host, with Paseo's Oh My Pi provider turned on (Paseo has it off by default), and the host kept awake.

Oh My Pi routes each model to an upstream provider (ChatGPT, Claude, OpenCode Go and others). Before sending, the plugin checks the usage windows `omp usage` reports for the model's upstream; an upstream without a usage report follows the limit message. Paseo provider profiles that extend `omp`, such as `omp-reserve`, are supported. Agents on any other Paseo provider are not resumed.

Subagents created by another agent are not resumed (their parent agent manages them).

## Install

```bash
paseo plugin install github:babo-jeonguk/paseo-usage-auto-resume
```

## Use

1. Open **Auto Resume** from the sidebar. The list stays empty until an agent hits a usage limit.
2. Keep using your agents as usual. When one stops at its limit, a resume appears in the list.
3. At the scheduled time, the agent is asked to continue in the same conversation.

Sending your own message to the agent, or archiving it, cancels its resume. So does the agent waiting for your permission when the resume is due.

In the list, each resume has:

- **Switch:** turn it off to skip this resume; turn it back on before its time to restore it.
- **+10m / time:** delay it by ten minutes, or select the time to enter another one.
- **Extra instructions:** add something to tell the agent with this continue. They are sent once.
- **Open:** go to the conversation.

The header switch turns every shown resume off or on together. **Recent activity** below the list shows how resumes ended in the last 24 hours.

Filter the schedule and activity by upstream, workspace or model. The activity summary shows how often continues were sent, average wait and the most frequent source of limits. **OMP usage** shows account windows, reset times and saved resets, with each account named by its email (shown only on the plugin's own screens, never logged). Select the quota pill above an OMP conversation to open the dashboard. A warning appears at 90% usage.

Under **Settings**, run usage diagnostics or test the routes used by recent sessions. Choose which OMP upstreams can resume, set retry delays, reset grace and attempt limits, or pause automatic resumes with snooze and UTC quiet hours.

A conversation with a resume also shows an **Auto Resume** button next to the message box. Use it to manage that resume without leaving the conversation, or select **Resume now** if the limit lifted early.

For a capped OMP conversation, you can also:

- **Use a saved reset** when offered. Confirm only if you want to spend one credit immediately. The charge is irreversible even if the follow-up message fails.
- **Automatically use saved resets** (a setting, off by default) spends one saved reset for you when a waiting resume would otherwise wait at least five more minutes, outside snooze and quiet hours, and then continues the conversation. A failed attempt is not repeated and the normal resume stays scheduled. You get a notification either way.
- **Try another OMP model** on a different upstream. Choosing **Switch and resume once** shares the conversation with that upstream. The model stays selected until you switch back. Automatic resumes never select a different model for you.

![The Auto Resume panel in a conversation stopped at its limit, with delay buttons, extra instructions and Resume now](assets/composer.png)

A resume waiting for verification means the plugin couldn't confirm your account or usage yet; it checks again at the time shown.

## Settings

Open **Settings → Plugins → Usage Auto Resume**; its settings are on the plugin's page.

![Settings with the background agents switch, and a switch for each Oh My Pi provider](assets/settings.png)

- **Providers:** turn resumes on or off for each Oh My Pi provider profile, such as `omp` or `omp-reserve`, and for each upstream. Turning one off cancels its pending resumes.
- **Time format:** show clock times as Auto (your device's locale), 12-hour or 24-hour everywhere in the plugin.
- **Resume background agents:** off by default. Turn it on to include agents Paseo hides from its lists and agents in background workspaces; turning it off cancels their pending resumes.
- **Continue prompt:** see the message sent to the agent and replace it. **Reset to default** brings back the built-in one, which also asks the agent to resume its unfinished subagents.

## Update

```bash
paseo plugin update usage-auto-resume
```

## Remove

```bash
paseo plugin remove usage-auto-resume
```

This also deletes the plugin's settings. Reservations and recent activity stay in `plugin-data/usage-auto-resume` in your Paseo home (`~/.paseo` by default); delete that folder to remove them too.

## Your data

- The plugin reads your agents' state, their recent limit messages and when recent prompts were sent, on the daemon host.
- Usage checks run `omp usage --json` on the daemon host with the credentials Oh My Pi already holds. The plugin never reads, saves or logs a sign-in token, and the checks use no model turns.
- Reservations, extra instructions and a changed continue prompt are stored on the daemon host. Extra instructions are deleted once sent.
- The continue message goes through Paseo to your existing agent, like a message you send yourself.

## More

[Behavior, data access and troubleshooting](docs/behavior.md) has the exact rules. To contribute, see [development and registry submission](docs/development.md). Ideas for handoffs are in [#4](https://github.com/babo-jeonguk/paseo-usage-auto-resume/issues/4).

## Credits and license

[MIT](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md). Inspired by [chat-resume](https://github.com/panrafal/paseo-plugins/tree/main/chat-resume), [paseo-continuity](https://github.com/keefeere/paseo-continuity), [paseo-limits](https://github.com/ortschun/paseo-limits) and [paseo-defer](https://github.com/tomgrin10/paseo-defer).
