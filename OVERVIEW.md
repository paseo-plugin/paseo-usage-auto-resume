Usage Auto Resume is a Paseo plugin for Oh My Pi (OMP). It asks the same OMP agent to continue its unfinished work once a usage limit resets, so you don't have to come back just to send "continue". Before sending it checks the usage windows `omp usage` reports for the model's upstream provider (ChatGPT, Claude, OpenCode Go and others); an upstream without a usage report follows the limit message.

The Auto Resume sidebar shows OMP usage windows, schedules and the last 24 hours of activity. Filter by upstream, workspace or model. Choose quiet hours and retry timing in settings, or move an individual reservation. Clock times follow your device by default, or show as 12-hour or 24-hour.

In a conversation, use Auto Resume to add instructions, resume early or, when offered, confirm spending a saved reset. Switching to another OMP model requires explicit consent: the conversation goes to that upstream and stays on the new model until you switch back.

In the plugin's settings you can choose which OMP providers and upstreams are resumed, include the agents Paseo hides as background (off by default), choose the time format, and change the message sent to the agent. Under Labs, an optional switch (off by default) retries a turn up to three times after the upstream reports it is overloaded.

## Setup

Requires Paseo daemon and app 0.16.0 or later, plugins enabled, Oh My Pi signed in on the daemon host with Paseo's Oh My Pi provider turned on, and the host kept awake. Agents on any other Paseo provider, and subagents created by another agent, are not resumed (their parent agent manages them).

Sending your own message to an agent, or archiving it, cancels its resume, as does the agent waiting for permission when the resume is due.

## Your data

The plugin reads agent state, recent limit messages and when recent prompts were sent on the daemon host. Usage checks run `omp usage` on the daemon host without using model turns; sign-in tokens are never read, saved or logged. Reservations, extra instructions and a changed continue message are stored on the daemon host; extra instructions are deleted once sent. The continue message reaches your existing agent through Paseo, like a message you send yourself.
