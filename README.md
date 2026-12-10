<p align="center">
  <img src="docs/readme/hero.png" width="100%" alt="FlowPlan: a plan as cards on a canvas, with the agent's chat on the right" />
</p>

<p align="center">
  <b>A desktop plan board for coding agents.</b><br />
  Your agent reads the code, asks what it needs to know, and lays the work out as cards.<br />
  You shape the plan, check the proposed changes, then run one card or all of them.
</p>

<p align="center">
  <a href="https://github.com/bariskau/flowplan/releases/latest"><b>Download</b></a> ·
  <a href="https://bariskau.github.io/flowplan">Website and guide</a>
</p>

---

## What it does

**Plan with your agent.** Describe a change on an empty canvas. The agent reads the project, asks a few questions with a recommended answer each, writes a short brief, and adds the cards. Nothing runs until you say so.

**Cards, in order.** Each card is one piece of work: Research, Planning, Create, Edit or Test. Dashed lines say which card waits for which, and a card shows *Ready* once everything it depends on is done.

<p align="center"><img src="docs/readme/plan.png" width="100%" alt="A plan's cards joined by dependency lines" /></p>

**See the changes before they happen.** Cards list the files they will touch. Open one to read the proposal: a sentence, a snippet, an exact diff, or the whole file.

**Run with Claude Code, Codex or Antigravity.** Run one card, or the whole plan in dependency order. FlowPlan picks the folder and agent and warns about uncommitted files or unfinished dependencies first. The agent works in a terminal where you approve its actions.

<p align="center">
  <img src="docs/readme/diff.png" width="49%" alt="A proposed diff for LoginForm.tsx" />
  <img src="docs/readme/run.png" width="49%" alt="The Run card sheet" />
</p>

**One chat per plan.** The panel on the right is the plan's own agent session. Card runs get their own sessions, collected under *runs*, so the chat stays readable.

**Feedback on the card.** Leave a question, a directive or an issue on any card. The agent answers or fixes it through MCP, and the answer stays next to the card.

<p align="center">
  <img src="docs/readme/chat.png" width="100%" alt="The plan's chat next to a card run" />
</p>

**History and undo.** Your edits and the agent's share one timeline. <kbd>⌘Z</kbd> undoes either, and each revision can be compared with the one before.

**Work on a plan together.** Host a plan in a room and others join with its ID and secret. Everyone edits the same canvas and sees each other's cursors. The plan travels peer to peer over WebRTC; a small signaling server only introduces the peers. Setups, TURN and troubleshooting are in [docs/collaboration.md](docs/collaboration.md).

<p align="center">
  <img src="docs/readme/history.png" width="70%" alt="History with a revision compared to the one before" />
</p>

## Connect the agent you already use

FlowPlan runs an MCP server at `http://127.0.0.1:3100/mcp` while it's open. Connect once:

```bash
claude mcp add --transport http flowplan http://127.0.0.1:3100/mcp
codex mcp add flowplan --url http://127.0.0.1:3100/mcp
```

Then ask it to plan in FlowPlan. It gets 19 tools for plans, cards, runs and feedback. Clients that only speak stdio, such as Claude Desktop, find their config in **Settings → MCP**.

## Install

Download the latest build for macOS (Apple Silicon or Intel, `.dmg`) or Ubuntu (`.deb`, AppImage) from [Releases](https://github.com/bariskau/flowplan/releases/latest). macOS builds are signed and notarized.

## Build from source

Needs Node.js 18+ and Rust, plus the [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.

```bash
npm install
npm run tauri:dev     # run in development
npm run tauri:build   # build the app
```

## License

MIT
