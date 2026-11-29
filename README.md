# Modern Codex Editor

A local desktop editor for LaTeX source, compiled PDF reading, and Codex-assisted review. It uses Electron, React, CodeMirror, and PDF.js.

[Watch the overview, Changes PDF and 45-second Beamer demonstrations](demo/README.md).

**Version 1.9.0** lets you review two papers side by side, ask for a fresh opinion on a rewritten passage, and complete LaTeX references as you type. [Changelog](CHANGELOG.md#190--paper-windows-and-review-continuity)

The repository root is the main **macOS editor**. Its setup, build, tests, and release run independently. The [Windows fork](windows/README.md) has its own source and setup instructions under `windows/`. Both versions are distributed here as source.

## Start here

- [Install and run on a Mac](docs/SETUP.md): repository access, prerequisites, executable paths, first launch, and safe updates.
- [Work on two papers](docs/USER_GUIDE.md#work-on-two-papers). Choose **File → New paper window** (Command+Shift+N). Each paper has its own review, model choice and Stop button. Opening the same paper again brings its window forward.
- [User guide and shortcuts](docs/USER_GUIDE.md): review a paper, accept or discuss suggestions, follow comments in the PDF, and compare versions.
- [Continue a review](docs/USER_GUIDE.md#continue-or-start-a-fresh-review): keep one ongoing paper conversation, or start fresh while retaining saved instructions and author decisions.
- [Choose review purpose and scope](docs/USER_GUIDE.md#ask-for-the-review-you-need): language, technical consistency or slides; review revisions since a selected version.
- [PDF review mode](docs/USER_GUIDE.md#pdf-review-mode): inspect the whole proposed revision in two PDFs, with a popup comment inspector and section decisions.
- [Import comments from Astra Pro or another reviewer](docs/USER_GUIDE.md#import-prepared-comments): prepare JSON, load it locally, and review each suggestion. Includes a [ready-to-use prompt](docs/USER_GUIDE.md#generate-comment-json).
- [FAQ and troubleshooting](docs/FAQ.md): saved files, recovery, Codex connection problems, compilation, and current limitations.
- [Privacy and local data](PRIVACY.md) · [Developer tests](TESTING.md).
- [Data & cleanup](docs/USER_GUIDE.md#data--cleanup): inspect and archive old builds or selected papers' editing data while preserving sources and exports.

These Markdown guides can be read locally without an account or internet connection. The same guides are available through **Actions → Help and shortcuts**, with local search.

## Overview

Open a `.tex` or `.txt` file, import prepared comments or request a review, then inspect each suggestion before applying it. **Accept** changes the working draft; **Save** writes the source file. Previewing or exporting a proposal does not accept it. Reopen recent work from **Continue a project…** or the filename arrow. **Review → Paste material** attaches background notes or external feedback. Common older text encodings open through a warning and preview that saves a separate UTF-8 copy; see the [user guide](docs/USER_GUIDE.md#first-session).

- **Source and comments.** Compare proposed wording, edit it, or discuss it before accepting. If you rewrite a passage and its comment loses its anchor, select the new wording and choose **Review this passage again**. You can revisit the earlier comment in History. [Working with changed passages](docs/USER_GUIDE.md#repair-comment-anchors)
- **Comparison versions:** keep the original text pasted into an empty draft and the full draft before each review. Choose a reference directly in Text diff or Changes PDF, using its name, date and text excerpt. The selected reference stays fixed through Save and reopening. [Comparing versions](docs/USER_GUIDE.md#compare-with-an-original-or-saved-version).
- **Early comments:** **Show suggestions while reviewing** (under Review’s **More options**) adds saved batches while Codex continues reviewing. Turn it off to collect advice in Waiting Codex results; Stop keeps comments already received.
- **Review history:** read saved instructions and answers, then use **Use these instructions again** to prepare a new request. Stopped or failed reviews report retained suggestions and waiting results; retrying delivery does not call Codex again.
- **Review controls and usage:** Review and Side Chat start with GPT-6.2 Sol, Extra high effort and Fast speed. Each picker also offers GPT-6.2 Astra when available. Your saved choices take precedence. Choose model, effort and speed together in Review; refresh the catalog and inspect replacement notices without changing your saved choice. Inspect local response times and reported tokens in [Usage & speed](docs/USER_GUIDE.md#usage-and-speed), with a separate account-limit refresh.
- **Changes PDF:** compare the draft with a fixed baseline using struck deletions and underlined additions, or a clean paper with change markers. The workspace comparison prepares a local PDF, then requests GPT-6.1 Sol explanations. A local-only option is available.
- **PDF mode:** choose **View → PDF mode** to preview the whole proposed revision, with Changes on the left and Proposed or Original on the right. Click a change to inspect, edit, accept or reject it in a popup. Bulk acceptance checks compilation, including a batch of one. Routine preview updates are local; Sol refinement is optional.
- **Context and guidance:** Codex can read the current draft and its folder/subfolders as needed; a visible, default-on checkbox controls folder access per paper. You can also import [comment JSON](docs/USER_GUIDE.md#import-prepared-comments) directly, convert outside prose feedback with Codex, or attach references and large pasted text. Short prompts identify the request and scope; Codex reads the unsaved draft, saved instructions, decisions and history through existing tools. Readable context views reuse existing records without extra files to maintain. Side Chat is a movable, resizable panel with its own Model, Effort and Speed controls, optional screenshots, inspectable context and batches of comments. Add individually without closing chat, or add all and review. **Discuss this** carries a chosen suggestion into a follow-up with its exact wording available in the readable chat history.
- **Beamer slides:** mark ordinary prose, bullet, block and column edits inside frames; use Fit page and a searchable slide outline. Crowded markup is flagged, and unsupported edits remain in Text diff. [Slide support and limits](docs/USER_GUIDE.md#beamer-slides). On macOS, ordinary SWP BMP figures are prepared automatically inside temporary builds; original source and images stay unchanged.
- **LaTeX navigation.** Command-click to jump between source and PDF, or choose Back to return. Hover over a `\ref{label}` or move the caret into it to see its heading or environment. Type `\ref{` to complete a label from the current root file. [Source and PDF navigation](docs/USER_GUIDE.md#read-the-corresponding-pdf-passage)
- **Returning to a paper.** Use **Review → Resume sections on saved draft** to pick up a section review after reopening. ME shows the draft date and the number of completed sections. **Actions → Files & history…** gives you saved versions and named PDF exports. [Section reviews](docs/USER_GUIDE.md#review-section-by-section)

PDF mode shares the workspace's source, comments, Save and Undo. Its Original snapshot lasts for the open paper session. Exports can contain tentative or removed text; live comment controls and tentative gray shading remain in the editor. See the [PDF mode guide](docs/USER_GUIDE.md#pdf-review-mode) for session behavior and limitations.

[Watch the 45-second Beamer demonstration](demo/2026-10-07/modern-editor-beamer-45s.mp4) · [55-second overview](demo/2026-09-28/modern-editor-overview-55s.mp4) · [Walkthrough, smaller downloads and captions](demo/README.md). The Beamer clip shows the current three-column layout with synthetic slides and a real Sol comparison; generation waits are shortened. The September recordings show earlier layouts. The current guide covers later additions, including two-PDF review, floating Side Chat and two-way PDF/source navigation.

## Install and run on Mac

Use Node.js 24 LTS with npm, full MacTeX, and your own Codex account for AI features. The locked dependencies install a separate **Codex CLI 0.170.0** for the editor; no Codex desktop app or global CLI is required. The minimum Node version is 22.18. Follow the [setup guide](docs/SETUP.md) before building. **Actions → Settings and Check setup** lets you choose the installed executables and check their versions.

From the repository folder containing `package.json`:

```sh
npm ci --ignore-scripts
npm rebuild esbuild
node node_modules/electron/install.js
npm run build
npm start
```

For AI review, open **Settings → Sign in for ME…** once (or run `npm run codex:login`). ME keeps its Codex sign-in and conversations separate from ChatGPT. Keep **Editor-managed CLI** in Settings; desktop Codex updates do not change it. See [Codex setup](docs/SETUP.md#3-configure-codex-if-you-want-ai-review).

**Upgrading from 1.8.0?** Quit ME, update the source, and repeat the installation and build commands above to pick up the new dependencies. Sign in once through ME. If an earlier paper asks to **Reconnect review**, that action keeps its saved comments, decisions and exchanges available. [Update instructions](docs/SETUP.md#launch-again-or-update)

The rebuild step prepares esbuild. The explicit Electron installer downloads or retrieves the pinned platform runtime and its licences. The build is local and writes `dist/`. `npm start` launches the desktop application without an HTTP server.

After the first build, `npm start` launches the editor again. **Try the working sample** provides prepared comments without calling Codex; compilation needs TeX. **Command+T** or **Command+B** compiles the current draft. **Accept** or **Shift+A** applies without compiling and advances; **Accept → Accept & compile** checks compilation first. The Reject arrow offers optional reasons, and the Discuss arrow opens quick discussion actions. **Shift+S** skips. Review shortcuts work while focused on the comments controls, outside typing fields. See the [shortcut reference](docs/USER_GUIDE.md#keyboard-shortcuts-on-mac).

For troubleshooting, **Settings → Copy setup details** copies editor, operating system, Codex and TeX versions with check status. It excludes paper text, file paths and account details.

The editor stores document recovery, reviews, paper settings, and saved source versions in a `.modern-editor` folder beside the paper. Application state and build snapshots live outside the checkout, in the OS application-data folder. **New draft asks where to save the paper.** Existing managed drafts are copied from legacy `.runtime/` storage with verification; originals are preserved. Export source creates a new source-only file; open that copy to continue working there. See [PRIVACY.md](PRIVACY.md) and the [recovery FAQ](docs/FAQ.md#how-do-i-recover-after-a-crash-or-an-external-edit).

## Development and licensing

[TESTING.md](TESTING.md) describes type checking, unit tests, real-TeX integration, and desktop checks, including their validation limits.

[Contributing](CONTRIBUTING.md) · [Security reporting](SECURITY.md) · [Changelog](CHANGELOG.md).

Apart from the demonstration videos and posters, the repository contains text source. `scripts/build.mjs` bundles the application; `src/main` handles local files, compilation, and Codex; `src/renderer` implements the interface; `src/shared` defines contracts and pure review logic. The bundled Scientific Word support file retains its original redistribution notice; see [its provenance](resources/tex-support/README.md).

The project source and original documentation use the [MIT license](LICENSE). We acknowledge [Kevin Bryan's original ModernEditor (July 2025)](https://github.com/kevincure/ModernEditor) and the subsequent [Modern-Editor-w-Import](https://github.com/slauerma/Modern-Editor-w-Import) browser port as earlier work in this editor's history. See [third-party notices and the preserved predecessor credit](THIRD_PARTY_NOTICES.md).

The build writes `dist/licenses/`, including Electron/Chromium notices from the installed runtime. Preserve these notices with distributed builds. Full collected npm license texts are included in the source checkout; refresh them with `npm run notices` when changing dependencies.
