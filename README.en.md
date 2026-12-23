[简体中文](README.md) | English

# <img src="plugins/dsh-tree-session/icon.svg" width="30" height="30" alt="Idea tree"> Idea tree

[![npm](https://img.shields.io/npm/v/dsh-tree-session)](https://www.npmjs.com/package/dsh-tree-session) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**Grow every conversation into an idea tree you can click your way through.**

Deep-diving, branching, diverging and wrapping up are all your moves; the host answers, deep questions go to an analyst consult, and distillation maintains memory for the whole tree. Tree data and memories stay in your workspace.

![Conversation with the idea-tree panel](plugins/dsh-tree-session/assets/screenshots/01-conversation-tree-panel.png)

## Explore like a tree, not a straight line

Start a new session in **tree-thinking** mode (树状思考) and every conversation becomes a tree:

![Tree-mode entry](plugins/dsh-tree-session/assets/screenshots/06-tree-mode-entry.png)
![Tool menu and idea-tree entry](plugins/dsh-tree-session/assets/screenshots/04-tool-menu-idea-tree.png)

- **Child card**: dig into anything in a reply as a new branch;
- **Divergence card**: jump to a related topic without breaking the main thread;
- **Branch card**: restart in a new direction, inheriting history up to that point;
- **Summary card**: wrap up a phase and organize the conclusions reached.

![Canvas context menu](plugins/dsh-tree-session/assets/screenshots/07-canvas-context-menu.png)

The right-side **Idea tree** panel (想法树) is the canvas: node hierarchy, links and current position at a glance; click a node to jump back to its conversation. Tree sessions carry a ring mark in the sidebar.

## Instant side-ask: answer now, without leaving the conversation

Select any text in a reply, right-click (or the floating capsule) and pick **Side-ask** (旁问): a temp card answers in a small window while the main conversation stays intact.

![Selection and side-ask capsule](plugins/dsh-tree-session/assets/screenshots/09-sideask-selection-capsule.png)

- Satisfied: promote it to a **child card** with one click;
- Not: close it — nothing is left behind.

Side-ask nodes appear on the canvas as dashed rings carrying their title, so lineage stays clear.

![Side-ask temp card](plugins/dsh-tree-session/assets/screenshots/02-sideask-temp-card.png)
![Side-ask answer](plugins/dsh-tree-session/assets/screenshots/03-sideask-answer.png)

## Click a term to ask

Key terms in tree-mode replies carry a clickable mark: click one and it side-asks on that term directly.

![Click a term to side-ask](plugins/dsh-tree-session/assets/screenshots/10-term-click-cursor.png)

## Let the tree remember for you

Hit **Distill this tree** (蒸馏这棵树) when a phase wraps: conclusions, exploration threads and background merge into weekly digests, tree-session memory and project memory; later conversations carry them by default.

![Distill turn and tree canvas](plugins/dsh-tree-session/assets/screenshots/05-distill-turn-canvas.png)

## Tune it to your level

The **Idea tree** section in Settings: cognitive profile (which domains to explain plainly vs. go deep on), side-ask effort and more.

![Settings: Idea tree section](plugins/dsh-tree-session/assets/screenshots/08-settings-cognitive-profile.png)

## Where your data goes

- **Tree & memory**: tree structure, card contents and distilled memories live only in your workspace (`.dsh-trees/`); the plugin itself builds no remote storage, has no telemetry and contacts no external service.
- **To be clear**: when answering, consulting or distilling, conversation content (including the tree context the model needs) is sent as usual to the model service you configured in DSH — the same path as any conversation; which provider it goes to is decided by your model config. With a local model, content stays on your machine.

## Install

See [INSTALL.md](INSTALL.md) (Chinese, self-contained, with verification and rollback). An optional host patch recipe is included: with it, term marks render as clickable links; without it, marks degrade to plain text and side-ask still works.

Full docs (composition / behavior spec / settings): [plugins/dsh-tree-session/README.md](plugins/dsh-tree-session/README.md) (Chinese).

## License

[MIT](LICENSE)

## Development acknowledgment

This plugin was developed jointly with a locally deployed Qwen4-35B-A3B and DeepSeek V4.1 Flash 1214.

## About the host patch

The package ships an optional host-patch recipe (`dsh-patch/`): it injects a rendering transform into DSH's markdown renderer so `@@term@@` marks in replies become clickable links (side-ask entry points). The recipe contains scripts and an injection snippet only — no DSH derivative code is shipped and artifacts are rebuilt on site; verification, rollback and baseline-drift handling live in [INSTALL.md](INSTALL.md).