# Noughtpad

A private notebook that remembers for you. Write on a blank page; Noughtpad keeps every note as a plain Markdown file on your computer, then shows you which notes belong together and how your thinking changes over time.

**[noughtpad.com](https://noughtpad.com)** · **[Download](https://noughtpad.com/download/)** (Mac with Apple Silicon, Windows, Linux) · **[User guide](https://noughtpad.com/guide/)**

![Related notes in Noughtpad](website/public/img/related-1280.webp)

Noughtpad is in beta. AI stays out of the way while you write and works quietly in the background, on your own computer unless you choose otherwise. It shows up through derived views (Journal, Related notes, Ideas over time) or when you ask.

- Design: [docs/DESIGN.md](docs/DESIGN.md)
- Roadmap: [ROADMAP.md](ROADMAP.md)
- Notes for maintainers (releases, sync builds): [docs/HANDOFF.md](docs/HANDOFF.md)

## What works today

- Blank-page capture with an Obsidian-style live-preview Markdown editor (CodeMirror 6)
  - headings, emphasis, links, task checkboxes, quotes, code, images rendered inline. Syntax shows only on the line you're editing
  - ```` ```mermaid ```` diagrams, `$$ … $$` / ```` ```math ```` blocks and inline `$…$` maths (KaTeX) render in place
  - paste rich text (web, Docs, Word) → Markdown. Copy → Markdown + rich HTML. URL over selection → link. Pasted or dropped files saved to `attachments/`: images render inline, `.mmd` files become diagrams, anything else (PDF, Markdown, Office, binaries…) shows as a file icon on its own line that opens in the system's app on double-click (Insert → File… too) `⌘/Ctrl+Shift+V` pastes plain text
- Autosave to plain `.md` files (`YYYY/MM/YYYY-MM-DD-HHMM-slug.md`) with minimal frontmatter. Files are written atomically and never rewritten behind your back
- Optional title, labels (Gmail-style, many per note) and source (title, URL), all hidden until you hover. Whether a note is personal or source-based is inferred from whether it has a source
- **Activity map** at the top of the Journal: a year of writing, one square per day, with notes this year, active days, current and longest streak. Informational only: no goals, reminders or badges
- A Write page that is only the editor. Separate pages for All notes (chronological, every note), Collections (by label) and the Journal (personal notes by day, week or month). The note list can be shown under the editor from the `⌘K` palette. Lists scroll infinitely and render only what's on screen
- Full-text search (SQLite FTS5) with `#label`, `type:personal|source`, `"phrases"`, prefix matching: `⌘/Ctrl+K`
- Opening a vault never blocks capture: catching up with changes runs in the background (10k notes: under 1 s first time, ~40 ms after)
- Edits from other apps (Obsidian, git, sync) are picked up live. The index in `.noughtpad/` is disposable and rebuildable
- Distraction-free by default: toolbar and sidebar appear on hover. `⌘/Ctrl+\` pins them
- **Related notes** (`⌘/Ctrl+J`, or the button in the top bar): notes that appear connected, each with the passage that matched, shared labels, same source and how far apart in time. "Not related" hides a suggestion for good, with undo. Suggestions quietly adapt to what you open and dismiss (no buttons to press; resettable from `⌘K`)
- **Search by meaning**: once turned on, `⌘K` finds notes by meaning as well as words. Opt-in: a ~65 MB local model is downloaded once, and notes never leave your computer
- **Ideas over time**: threads you keep returning to, ideas forming in recent weeks, dormant ideas, what you read that seems to have shaped later notes, and questions you never came back to. Open a thread to see it month by month: which source a note may build on, which earlier note it returns to, and where you may be rethinking it. Deterministic and local; nothing is generated
- Global quick capture: `⌘⇧Space` (macOS) / `Ctrl+Shift+Space`

## Sample notebook

`samples/vault` holds 37 realistic notes from 2026 (regenerate with `python3 scripts/generate-samples.py samples/vault`): a VC thesis that evolves over the year, a half-marathon plan begun in October, customer-discovery notes from *The Mom Test*, presentation-software ideas, travel plans, sourdough, a Mermaid diagram, maths, tasks, a titled note and a plain Markdown file with no frontmatter.

```sh
pnpm dev:sample           # copy to ~/Noughtpad Sample and run the app on it
pnpm sample --reset       # restore the pristine samples (only deletes a folder it created)
pnpm sample --to <dir>    # copy somewhere else
```

`dev:sample` opens the copy for that session only, via the `NOUGHTPAD_VAULT` environment variable. Your remembered notes folder is left alone, and edits made while testing survive re-runs.

## Development

Prerequisites: Rust (stable), Node 22, pnpm, and the [Tauri system dependencies](https://v2.tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm tauri dev        # run the desktop app
pnpm dev              # UI only, in a browser, with an in-memory mock backend
cargo test --workspace
pnpm test && pnpm typecheck
```

Local embeddings use ONNX Runtime, statically linked by default; the build downloads it from `cdn.pyke.io`. Offline, build with `--no-default-features --features embedding-dynamic` and point `ORT_DYLIB_PATH` at a `libonnxruntime` (e.g. from the `onnxruntime` PyPI wheel). Real-model test: `cargo test -p noughtpad-core --features embedding-static -- --ignored model_`.

Layout:

| Path | What |
|---|---|
| `crates/noughtpad-core` | UI-agnostic engine: note format, vault, SQLite/FTS5 index, file watcher |
| `src-tauri` | Desktop shell: exposes the core as Tauri commands and events |
| `src` | React + TypeScript UI. `src/editor` holds the CodeMirror live preview, clipboard and block renderers |

## License

[Functional Source License 1.1, Apache-2.0 future license](LICENSE.md) (`FSL-1.1-ALv2`).

You may use, modify and redistribute Noughtpad for any purpose **except** a Competing Use, meaning offering it, or something substantially similar built from it, as a commercial product or service. Each release becomes available under Apache-2.0 two years after it is published.

## Contributing and security

Bug reports and ideas are welcome in [Issues](https://github.com/pdmesh/noughtpad/issues). Contributions are accepted under the terms in [CONTRIBUTING.md](CONTRIBUTING.md), and everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

Found a security problem? Please report it privately, as described in [SECURITY.md](SECURITY.md).
