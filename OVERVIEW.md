Usage Auto Resume is a Paseo plugin for Oh My Pi (OMP). It asks the same OMP agent to continue its unfinished work once a usage limit resets, so you don't have to come back just to send "continue". With Labs on, it can also retry a turn after the provider reports an overload. Before sending it checks the usage windows `omp usage` reports for the model's upstream provider (ChatGPT, Claude, OpenCode Go and others); an upstream without a usage report follows the limit message.

The Auto Resume sidebar shows OMP usage windows, saved resets, schedules and the last 24 hours of activity. Filter by upstream, workspace or model. Choose quiet hours and retry timing in settings, or move an individual reservation. Clock times follow your device by default, or show as 12-hour or 24-hour. Each account's quota appears on its own card and above its OMP conversations, and a warning appears when a usage window reaches 90%.

In a conversation, a composer pill opens the Auto Resume panel, where you can add instructions, resume early, or, when offered, confirm spending a saved reset. Switching to another OMP model requires explicit consent: the conversation goes to that upstream and stays on the new model until you switch back (for up to 24 hours or until the plugin restarts). Saved resets can also be spent automatically (off by default) when a waiting resume would otherwise wait at least five more minutes, outside snooze and quiet hours, for a verified account and model.

In the plugin's settings you can choose which OMP providers and upstream accounts are resumed, include the agents Paseo hides as background (off by default), control saved-reset spending, choose the time format, and change the message sent to the agent. Under Labs, an optional switch (off by default) retries a turn up to three times after the upstream reports it is overloaded.

## Setup

Requires Paseo daemon and app 0.16.0 or later, plugins enabled, Oh My Pi signed in on the daemon host with Paseo's Oh My Pi provider turned on, and the host kept awake. Agents on any other Paseo provider, and subagents created by another agent, are not resumed (their parent agent manages them).

Sending your own message to an agent, or archiving it, cancels its resume, as does the agent waiting for permission when the resume is due.

## Your data

The plugin reads agent state, recent limit messages, when recent prompts were sent, recent session routes, provider configuration and session launch details (paths and credential-presence flags only) on the daemon host. Usage checks run `omp usage --json` on the daemon host without using model turns; saved resets are listed and spent through `omp usage reset`, and bare model ids are resolved with `omp models --json`. Sign-in tokens are never read, saved or logged, and account emails appear only on the plugin's own screens and are never logged. Reservations, extra instructions and a changed continue message are stored on the daemon host; extra instructions are deleted once sent. The continue message reaches your existing agent through Paseo, like a message you send yourself.
