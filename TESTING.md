# Testing

Run commands from the repository root after following [SETUP.md](docs/SETUP.md). Current automated and desktop evidence is from macOS. Windows and a fresh colleague-machine installation have not been validated; the commands below are not a Windows support claim.

[GitHub CI](https://github.com/slauerma/modern-editor-local/actions/workflows/ci.yml) records typecheck, offline test, and build results for each pushed commit.

```sh
npm run typecheck
npm test
npm run build
```

The unit suite covers source and review state, save/recovery behavior, proposal diffs, version history, PDF navigation decisions, and Codex request handling with a local fake server. Review-action tests cover bulk dismissal with one Undo/Redo, preserved Later/history/discussion and later arrivals, and question relinking that retains earlier wording without weakening replacement matching. Setup tests check that copied version summaries exclude private data; Help tests check release-version consistency and searchable release notes. The suite does not call an account or model service. Tests create disposable `.test-runs/` folders, and some also write `test-evidence/`.

`tests/rejected-suggestions.test.ts` covers repeated occurrences and continuous anchor mapping, including deletion of the rejected block. Feedback tests cover current per-batch decisions, prepared guidance, replay and delivery outcomes. Result-arrival and usage-ready tests distinguish recovery persistence, actionable edits/questions, manual delivery, final-only results and request identity. Native feedback checks also exercise Undo, source preservation, retained item coverage and PDF export.

PDF-review lifecycle regressions cover Stop during cached validation, hide/return retry, final revalidation of a Sol-refined set, and late reverse lookups after leaving or replacing a snapshot. Chat tests cover readable saved exchanges, retained numbered indexes and exact selected wording. Ownership tests distinguish an accepted edit from later manual rewriting inside its broader passage.

`tests/readable-context.test.ts` checks short prompts without embedded paper or saved history, paged reads of the unsaved draft, searchable instructions and decisions, historical exchange navigation without old prompt payloads, cancellation, and review-scope validation. It also verifies that Side Chat with additional reading off exposes only the selected source context. These documents are read-only views of existing state; the model does not maintain them. For a live synthetic check, verify actual reads of `current-draft`, `paper-instructions` and `review-decisions` before publishing applicable comments; a successful mocked read alone does not establish live behavior.

Reference tests cover remembered native-picker grants, current unsaved text, bounded PDF/text search, path replacement, revocation, cancellation and source-use records. Build-input tests distinguish the **50 MB / 500-file** discovery threshold from the **200 MB / 2,000-file** required-input cap. They cover deterministic narrowing, a required 60 MB resource, reported size totals, explicit Codex-request preparation, and rejected paths, omissions and excessive limits. Mocked model answers test the control flow, not suggestion quality. BMP tests generate a synthetic image in memory and check macOS conversion, display dimensions, line positions, original-file preservation, dependency validation and restored PDFs. The build-input integration includes an ordinary Beamer proposal with this image.

## Close-project cleanup

`tests/data-cleanup.test.ts` also covers multi-paper discovery, open-paper protection, one archive across selected papers, old-build-only cleanup, unsaved recovery and changed-source guards. `tests/changed-review.test.ts` checks exact deletion/context views, limits, baseline identity, unsaved drafts, scoped replacement acceptance and early publication. After building, `node scripts/check-cleanup-review-quality.mjs --playwright-package /path/to/playwright/package.json` exercises Settings cleanup, cancellation, changed-file refusal, verified archives, purpose/scope selection and accepting an early suggestion during review. It uses synthetic papers and controlled replies in an isolated desktop profile. Set `ME_TEST_EVIDENCE` for screenshots and the result receipt.

`tests/project-cleanup.test.ts` covers full inventories, verified recovery archives, changed files and archive copies, ownership, links, partial failures, and reopening without restoring cleared legacy records. After building, run `node scripts/check-project-cleanup.mjs --playwright-package /path/to/playwright/package.json` for the isolated desktop workflow: normal close, Save before cleanup, full paths/dates/sizes, cancellation, in-flight writes, refreshed confirmation and reopening. It uses synthetic papers and a separate profile, without model calls. Set `ME_TEST_EVIDENCE` to preserve screenshots and the result outside the disposable run.

## Editing two papers

After building, run `node scripts/check-paper-windows.mjs --playwright-package /path/to/playwright/package.json` with local TeX. The check opens two synthetic papers, verifies duplicate-file focus, uses a different model in each and keeps one review and its PDF open while the other paper stops, clears builds or closes. It also tests passage reassessment with Accept and Undo, LaTeX reference previews and completion, resuming a section review after reopening, and recovering from a failed Quit. Model replies are controlled. Set `ME_TEST_EVIDENCE` to choose where to save screenshots and results.

## Parallel review, Side Chat and anchor repair

After building, run `node scripts/check-parallel-codex.mjs --playwright-package /path/to/playwright/package.json` for isolated desktop checks of simultaneous requests, model selection during review, independent cancellation, streamed comments, Undo and closing with work in flight. It uses synthetic text and controlled model replies. Set `ME_TEST_EVIDENCE` to retain the result and screenshots outside the disposable run. Unit tests also cover concurrent review-history and source-use commits.

## Anchor repair and review model choice

Review-continuation tests in `tests/review-conversation.test.ts` cover persisted thread resumption across app-server restarts, explicit Fresh review, paper/history separation, current source and author decisions, failure/cancellation, section continuity, rejection-reason Undo, and cumulative usage accounting. After building, `node scripts/check-review-continuity.mjs --playwright-package /path/to/playwright/package.json` checks the controls, optional reasons, saved instructions, history and close/reopen in an isolated Electron profile with controlled model replies. Set `ME_TEST_EVIDENCE` to preserve screenshots and the result receipt outside the disposable run.

The same workflow check covers **Reconnect review**, preservation of saved exchanges, and the Settings sign-in/cancel controls with controlled authentication replies. `node --experimental-strip-types scripts/check-review-storage.mjs` checks the real pinned CLI’s separate home and effective SQLite location despite conflicting inherited settings. It obtains and validates an official sign-in URL without opening it, then cancels; it never signs in or starts a model turn. The login callback needs permission to listen on localhost. Owned children must exit; an independent test client must survive login cancellation. Persistent resumed turns and reading tools are checked separately against the localhost synthetic provider below. These checks do not establish access to a real account.

For a live smoke check, use a synthetic paper: establish a harmless agreed term, Continue after editing the draft, and verify both remembered terminology and the newly read source. Fresh should start separately. Record actual timings and reported usage; a short smoke check does not establish a performance benefit.

`tests/anchor-repair.test.ts` covers exact candidate selection, missing/uncertain wording, stale-result rejection, cancellation, one-step Undo, background arrivals and persistence. The service test asserts Sol with High effort and Fast mode, independent of paper settings.

After building, run `node scripts/check-anchor-repair.mjs --playwright-package /path/to/playwright/package.json` with an existing Playwright installation. It uses an isolated Electron profile and synthetic text to check the warning and Details actions, Undo, edits during a request, cancellation, close/reopen, and Review → Model → Save settings without losing review instructions. Model replies and the catalog are controlled; this check sends no source to a model. `ME_TEST_EVIDENCE` can select the screenshot/receipt directory. Successful disposable runs are removed after Electron exits.

## Executable selection boundary

The tool-settings and managed-Codex unit tests cover rejected unselected paths, tool-specific native choices, discard, stale picker completion, saved custom installations, legacy migration, supported symlink paths and configuring one tool while the other is unavailable. After building, run:

```sh
node scripts/check-executable-authority.mjs --playwright-package /path/to/playwright/package.json
```

This uses real Electron IPC and synthetic child executables in an isolated runtime/profile. It tries both Codex and TeX paths through Save, Check setup, model listing, sign-in and copied diagnostics; none may launch or persist an unselected tool. It also checks positive selection/use, discard, Settings close, renderer reload/loss, delayed picker completion and saved choices. Native file-dialog results and browser sign-in are controlled; it uses no real account or remote model request. It does not establish OS sandboxing or trust in a selected binary. Set `ME_TEST_EVIDENCE` to retain screenshots and results outside the disposable run.

## Real TeX integration

```sh
npm run test:compile
```

The `pretest:compile` hook runs `scripts/generate-compile-fixtures.mjs`. That script reads no outside artwork and deterministically generates two ignored files:

- `fixtures/audit-paper/figures/allocation.pdf`: a small vector identity-allocation diagram.
- `fixtures/texpile/allocation.jpg`: a grayscale diagonal diagram encoded directly from numeric pixel blocks.

No PDF, JPEG, font, or other binary fixture is checked in. The generated files preserve coverage for both PDF and JPEG graphic inclusion. To run a single compile integration file directly, generate the graphics first:

```sh
node scripts/generate-compile-fixtures.mjs
node --experimental-strip-types --test tests/compile.audit.ts
```

The compile suite requires the MacTeX locations documented in the README. It exercises pdfLaTeX, LuaLaTeX, XeLaTeX, BibTeX, relative source/graphics inputs, Unicode paths, local fonts, missing glyphs and references, candidate validation, preserved PDFs, Scientific Word macros, and SyncTeX. The multilingual tests locate the installed `FreeSerif.otf` font using `kpsewhich` and copy it only into an ignored test run.

Large-folder cases include an unrelated 60 MB file, computed inputs requiring an explicit unverified preview, preserved earlier PDFs and cancellation during local planning.

Compile tests run serially and may take several minutes. They write logs, temporary paper copies, and compiled output under `.test-runs/` and `test-evidence/`. These directories and the generated fixture graphics are ignored. A missing TeX package or binary should be fixed in the local installation before retrying the relevant test.

`tests/build-records.test.ts` uses synthetic compilers and canary files to check log/metadata symlinks, hardlinks, directory replacement, retained-handle races, forged legacy markers, bounded artifact reads, conservative cleanup, cold PDF restoration and interrupted storage migration. The real compile suite also checks prepared BMP source restoration, failed/cancelled builds and source recovery. These checks harden file handling; they do not establish an OS sandbox for TeX.

Beamer regressions are included in `test:compile`, or run `node --experimental-strip-types --test tests/beamer.integration.ts` separately. They compile synthetic 16:9 presentation and 4:3 handout decks, exercise inline prose in frames/lists/blocks/columns, verify actual comparison anchors and explicit code omissions, and detect an overflowing slide. Unit tests also protect repeated-title/untitled frame insertion/deletion and exact source reconstruction. For desktop checks, try **Fit page** with a wide PDF pane in a short window, reopen the paper, search a slide title in Outline, and inspect a marked slide. Live Sol checks, when requested separately, must use actual rendered pages and report crowding even when TeX succeeds.

## Source/PDF navigation

The unit tests cover reverse SyncTeX output, valid point requests, unchanged/changed source mapping, searchable LaTeX structure and navigation bookmarks following edits. The real SyncTeX integration checks both directions, paths with spaces, changed snapshots, included-file rejection and comparison-source separation:

```sh
node --experimental-strip-types --test tests/pdf-navigation.integration.ts
```

The isolated native check uses real TeX and a synthetic manuscript, disables model calls, and checks mouse jumps, right-click navigation, Back, searchable outline with keyboard focus, obsolete requests, quiet stale-PDF notices and source popups over stationary PDF-mode panes. Use an existing Playwright installation:

```sh
node scripts/check-source-navigation.mjs --playwright-package /path/to/playwright/package.json
```

Set `ME_TEST_EVIDENCE` to choose the screenshot/receipt directory; otherwise it stays in the disposable run directory. Native Electron launch may need macOS access outside a restricted shell sandbox. The current editor and its manuscript are not used by this check.

## Desktop smoke check

The focused native discussion regression uses Playwright as an optional test tool. It is separate from `npm test`. Use an already installed copy with the `--playwright-package` option, or install it locally without changing the checked-in dependency lockfile:

```sh
npm install --no-save --package-lock=false playwright
npm run build
node scripts/check-discussion-proposals.mjs
```

For an existing installation, pass its package manifest, for example `node scripts/check-discussion-proposals.mjs --playwright-package /path/to/testing-tools/package.json`. This opens an isolated Electron copy with synthetic files, controlled model replies, and predetermined file-picker choices. It does not contact Codex or compile a paper. Screenshots and a JSON receipt stay in ignored `test-evidence/`; disposable paper/runtime copies stay in `.test-runs/`. The receipt distinguishes simulated responses from actual renderer/file operations.

The regression checks review focus and invokes the registered native Undo command. Test physical keyboard shortcuts manually as part of the sample check below; simulated browser key events do not establish operating-system shortcut delivery.

### Manual sample check — no Codex request

After `npm run build` and `npm start`, choose **Try the working sample**. It has prepared comments, but no prepared discussion replies.

1. Compile the sample with **Command+T**, then use **Command+B** after it finishes. Both shortcuts should invoke Compile; repeating either during an active build should not queue another build. Inspect a comment's contextual **Changes**, **Clean** and **Edit** views; only Edit exposes the exact replacement span.
2. Focus the comment controls, use **Shift+S** to skip, and **Shift+A** to accept a valid suggestion without compiling. Confirm that focus stays in the comments so another Shift+A works. Check **Accept** and **Option+Enter** too. Use Undo and confirm that the source and review decision return. Verify uppercase A/S can still be typed normally inside a replacement or note field.
3. With two current, nonoverlapping pending replacements, choose **Details → Accept all applicable (N)**. Verify one combined compile and one Undo for the applied source changes and decisions. Include question, stale, overlapping and Later controls and confirm they remain for individual review.
4. Use **Accept & compile** on a synthetic candidate with a warning such as `\ref{missing-label}`; verify that acceptance pauses with an explanation and unchanged source. Inspect the candidate PDF, then use **Apply despite warnings** after a successful build with verified inputs. Undo the application. Change the source or proposal while a warning is pending and confirm it requires a new check; changed compilation inputs must also block application. Failed or unverified builds must not offer the override. The current warning check includes pre-existing warnings and does not compare them with an earlier build.
5. Click ordinary **Accept** and confirm that the PDF is marked older and no build starts. Undo, then choose **Accept & compile** on a clean suggestion: it should compile once, apply and retain the accepted comment while you inspect the PDF highlight. Use Next comment to continue; the source remains unsaved until Save.
6. Put one pending comment in Later. Use **Details → Reject all remaining (N)**, inspect History, and Undo once. Confirm the pending batch returns, Later remains set, and source text and discussions are unchanged.
7. Add an author question to a source selection and rewrite that passage. Use **Link question to current selection** and verify that the card retains Earlier wording beside the Linked current passage. Undo the link and confirm the source stays unchanged by linking. Replacement suggestions must still require exact original text for reattachment.
8. Open Help and Settings, verify version **1.9.0**, inspect the Changelog, and use **Copy setup details**. Inspect the copied summary for editor/OS/Codex/TeX versions and check status, with no paper text, paths or account data.
9. Save, compare with the retained original, and reopen the sample to check saved comments and source. Test Undo before quitting; its history is session-only.
10. At 1000 × 740, switch Source/PDF tabs; at a larger size, test all View arrangements. Verify source Undo, replacement edits, PDF reading position and zoom survive. Check long contextual diffs, Clean/Edit switching, visible package additions, search/copy, and manual scrolling during a pending PDF jump.
11. Make an unsaved edit, then **Close project**. Confirm Home has no paper panes or old chat/error context, and restarting stays at Home. Reopen the same paper and check recovered source, comments and reading position. Try closing during a review/build; late results must not reappear on Home. A failed recovery write must keep the project open.

This check needs the local TeX toolchain but no model/account call. Source remains in the generated sample folder. See the [user guide](docs/USER_GUIDE.md) for the controls and [FAQ](docs/FAQ.md) for recovery.

### Codex Side Chat checks

After building, `node scripts/check-help-chat.mjs` runs an isolated Electron check with synthetic papers, screenshots and controlled replies. If Playwright is installed elsewhere, pass `--playwright-package /absolute/path/to/playwright/package.json`. It checks context/version, image attachment and normalization, cancellation/retry, individual and batch comment import with Undo, repeated additions after rejection, selected-suggestion follow-ups, changed-source guards, dragging/resizing/collapsing without losing drafts or pending replies, switching unsent conversation drafts, minimum-size composer and context-menu bounds, placement reset, separate chat model/effort/speed, supported model options and restart persistence. The PDF review regression also checks that moving and resizing chat leaves both actual PDFs and their scroll positions unchanged. It uses a simulated paste event; physical operating-system clipboard delivery is a separate manual check. It makes no model request.

`tests/chat-suggest.test.ts` covers the separate Sol Low/Fast action, durable early delivery, final-answer deduplication, Stop, failed result/chat writes, selected-passage boundaries and cumulative batch limits. `node scripts/check-chat-suggest.mjs --playwright-package /path/to/playwright/package.json` exercises **Suggest edits** in an isolated Electron profile: comments arrive with regular review auto-add off, Accept/Reject work while the reply continues, Stop retains comments, later arrivals preserve Undo, and ordinary chat preferences remain unchanged. Set `ME_TEST_EVIDENCE` to keep screenshots and the receipt outside the disposable run. Controlled replies verify behavior; a separate live synthetic request is needed to measure actual first-batch timing.

`node --experimental-strip-types scripts/check-chat-images-protocol.mjs /absolute/path/to/codex` uses the supported installed Codex runtime and a synthetic HTTP provider on localhost. It verifies that screenshot bytes reach the provider as an image input and that no account credentials accompany the request. The server replies with a fixed answer; this establishes transport, not visual understanding. Both checks put local results in ignored `.test-runs/` folders and may need permission to launch Electron or listen on localhost.

For a manual chat smoke check, paste/drop an image, inspect its thumbnail and context, ask about a synthetic error, then request a revision to a selected passage. Request several comments, add one and then **Add all and review**, and verify that both actions leave the source unchanged. Individual addition should keep chat open; **Discuss this** should put the chosen wording in the next request preview. Verify that closing/reopening the drawer preserves the conversation. Live answer quality requires an explicitly sent account request.

### Optional live Codex check — uses your account

On a synthetic paper, request a short language review. Ask one resulting comment, “Make the suggested change more compact.” Check that the reply's exact **Suggested wording** is readable separately from the explanation. **Use this wording** should update the proposal only; inspect it, accept it, then Save. Also check cancellation and any reported unsupported effort/Fast setting as needed.

In Settings, load the model catalog and choose **GPT-6.2 Sol** or **GPT-6.2 Astra** if your account offers it. Save, restart ME and verify the choice. Send a review with each model you intend to use. Returning to **Use Codex default** should clear the editor’s explicit choice.

Live requests use the account signed in through ME and can consume its allowance. The automatic tests above use controlled replies. Use the optional live check to verify your account connection and assess the suggestions.

## Incremental review and model refresh

`tests/review-publisher.test.ts` covers durable early batches, duplicate final comments, invalid batches, failed storage, cancellation and preserved conversation history. `tests/codex.test.ts` checks model replacement metadata, disabled automatic model routing and separate first-batch timing. `scripts/check-review-batches.mjs --playwright-package /path/to/playwright/package.json` runs a synthetic native UI check for catalog refresh, explicit replacement, toggle-on/off delivery, selection, Stop and changed-draft confirmation. Set `ME_TEST_EVIDENCE` to an isolated output folder. It uses no account or live model; live quality and latency require a separate synthetic model check.

## Real Codex configuration check — no account request

```sh
node --experimental-strip-types scripts/check-codex-isolation.mjs
```

The probe defaults to the editor-managed CLI installed by `npm ci --ignore-scripts`. Use `--codex /absolute/path/to/codex` for another executable location. The currently supported runtimes are **0.153.4**, **0.154.0-alpha.6.2**, **0.155.0-alpha.2.6**, **0.155.0-alpha.9.2**, **0.160.1**, **0.163.0** and **0.170.0**; an unknown version must fail closed. The script uses a disposable Codex home and synthetic trusted project under `.test-runs/`, without copying credentials or changing your normal configuration. It never starts a model turn.

To check each 6.2 model, run `scripts/check-reference-protocol.mjs` with Node, the CLI path and `ME_TEST_CODEX_MODEL` set to `gpt-6.2-sol` or `gpt-6.2-astra`. The synthetic localhost responder exercises fresh and resumed turns, including a refused write and a progress announcement with and without a final answer.

The positive control demonstrates that the old empty-table override starts a harmless MCP server and exposes its tool. The corrected cases use the actual editor client, with inherited home configuration, home plus trusted-project configuration, and an inherited desktop-launcher identity. All must report every server disabled, expose no MCP tools/resources, and leave the startup markers absent. The probe uses automatic tool approval settings to ensure that rejecting approval callbacks is not mistaken for disabling a server. It records CLI version and tested source hashes in ignored `test-evidence/`.

Run this check after changing the client policy or CLI version. A successful probe alone does not authorize adding a new supported version: review its protocol, feature defaults and configuration behavior as well. It verifies static inherited configurations and the pre-request inventory gate, not an operating-system sandbox or every built-in capability. Mocked tests additionally cover malformed configuration, unexpected/active servers, incomplete pagination, and refusal before any paper text is sent.

## Real Codex reference protocol — synthetic provider

```sh
node --experimental-strip-types scripts/check-reference-protocol.mjs /absolute/path/to/codex
```

This complements the configuration probe. It runs the actual editor client and installed supported CLI against a deterministic localhost Responses provider, using disposable HOME/CODEX_HOME folders, synthetic references and no account credentials. With references enabled, list/read/search must round-trip and the complete advertised tool surface must match the allowlist. Without references, code-mode execution must be refused. It also checks that host skills, agents and the inherited synthetic MCP server are unavailable. This is transport/configuration evidence, not model-quality testing or an operating-system sandbox.

Receipts contain versions, checks and source hashes, not prompts or tool output. Passing runs remove their temporary inputs and retain `results.json`. Set `MODERN_EDITOR_PROBE_OUTPUT` to an excluded scratch parent when working in a synced folder. The probe may need local-listener and process-launch permission. An unknown CLI version must fail; do not extend support based on a probe alone.

## CI and preparing a release candidate

The committed GitHub Actions workflow runs type checking, offline tests and the build on macOS with Node 24, read-only repository permissions and no account credentials. It does not run TeX, native desktop interaction, live Codex requests or a secret scanner. See the [CI runs](https://github.com/slauerma/modern-editor-local/actions/workflows/ci.yml) for a particular commit.

For a release candidate, start from a fresh checkout of its commit and record the exact macOS, Node, npm, Electron, Codex and TeX versions:

```sh
npm ci --ignore-scripts
npm rebuild esbuild
node node_modules/electron/install.js
npm run typecheck
npm test
npm run build
npm run test:compile
npm audit --include=dev
node --experimental-strip-types scripts/check-codex-isolation.mjs
```

Also run the references-on/off protocol check above, then the desktop regression above. Audit all dependencies, including development dependencies: Electron is a development dependency but runs the app. Review the exact Git tree and reachable history with a redacting secret scanner, and inspect binary assets separately. Do not upload private logs, scanner matches, or manuscript-derived test evidence to public CI or issues. See [SECURITY.md](SECURITY.md) for reporting guidance.


## Viewer regression

After building, run `node scripts/check-viewer.mjs` with an installed Playwright package (or pass `--playwright-package /absolute/path/to/package.json`). It launches an isolated Electron profile with synthetic `.txt` and `.tex` files. It checks text preview/acceptance/Save/Undo, one controlled preamble answer, actual local TeX proposal compilation, candidate highlights, unsupported previews, delayed replies, layouts and reopening. No live model request or account credentials are used. Screenshots and the receipt remain local under `test-evidence/`; successful disposable runs are removed after Electron exits.

`node scripts/check-comparison-versions.mjs --playwright-package /absolute/path/to/playwright/package.json` checks real clipboard pastes, pre-review checkpoints, `.txt` save history, named references and direct selection without changing source or Undo. It restarts the isolated editor to check that the selected reference survives, and checks compact layout and keyboard dismissal. Model replies are controlled; no account request is made. Set `ME_TEST_EVIDENCE` for screenshots and the process-exit receipt. `tests/comparison-versions.test.ts` also covers exact snapshot bytes, selected-passage reviews retaining the full draft, failed storage/model requests, tampered records and sibling-paper isolation.

The Changes PDF checks cover exact source reconstruction, block alignment, omissions, validated arrangements, bounded reason recording, cancellation and preservation of ordinary PDFs. `tests/changes-pdf.integration.ts` uses real TeX for marked prose, mathematics, deletions, unsupported labels and proposal previews. After building, `node scripts/check-changes-pdf.mjs --playwright-package /path/to/playwright/package.json` runs an isolated native Electron check with synthetic papers and a controlled arrangement response; it makes no live Codex request. It also checks margin-note clicks, revision-markup/clean-paper switching without additional model calls, clean deletion details, stale-result rejection, cancellation and close/reopen.

The additional `node scripts/check-changes-local-first.mjs --playwright-package /path/to/playwright/package.json` regression holds controlled Sol replies until the local PDF is readable. It verifies elapsed status, canvas and reading-position preservation, open explanations, cache invalidation after a real included-file change, rejected/stale replies, Stop, and source-note-only comparisons returning to the same cached PDF. The dense-prose case also checks compact controls at two window widths. Set `ME_TEST_EVIDENCE` to an excluded local folder to choose where screenshots and the receipt are saved.

## PDF review mode regression

After building, run `node scripts/check-pdf-review.mjs --playwright-package /absolute/path/to/playwright/package.json`. It uses an isolated Electron profile and a synthetic manuscript with real local TeX. It checks the whole-revision preview, measured inline clicks, stable page geometry and scroll positions while the inspector opens/expands/moves, tentative/accepted cues, rejection, edited wording, section decisions with Undo, native Find, and returning to the workspace. Its Sol replies are controlled; it makes no account request. It also checks both comparison save menus against the exact captured PDF/LaTeX, cancellation, refusal to overwrite source, and bulk rejection of unmatched comments with History and Undo. Files & history exports each named PDF-mode snapshot while a different workspace build is hidden. A single-item bulk acceptance must compile, preserve the source and decisions on a real TeX failure, and apply valid wording as one Undo action. Set `ME_TEST_EVIDENCE` to select the local screenshot/receipt directory. The receipt records the owned Electron process exit; disposable test inputs stay in `.test-runs/` for cleanup.

`tests/pdf-review.test.ts` covers ephemeral whole-revision planning, exact nested heading scopes, acceptance/rejection/Undo, new arrivals, overlap/stale exclusions and ownership when a discussion turns a question into a proposal.

## Managed CLI setup smoke check

After the normal build, `node scripts/check-managed-codex.mjs --playwright-package /absolute/path/to/playwright/package.json` opens an isolated Electron copy. It checks the home/Help credits, managed/custom CLI settings, a local version check and bundled installation instructions from a relocated app directory. It uses no paper, account sign-in or model request. Evidence goes to an ignored `.test-runs/managed-cli-desktop-*` folder; Electron launch may need permission.

## Writing workflow regression

After building, run `node scripts/check-writing-conveniences.mjs --playwright-package /absolute/path/to/package.json`. It uses an isolated Electron profile and synthetic paper with real local TeX. Model calls are disabled. It checks large pasted context and clipboard copying, saved guidance and chat preview invalidation, Use original/Undo, checked acceptance with explicit Next, Classic layout and reopening, and exact PDF export. Set `ME_TEST_EVIDENCE` to choose a local evidence directory. Passing runs remove disposable inputs after Electron exits.

`node scripts/check-feedback-batches.mjs --playwright-package /absolute/path/to/package.json` checks a 42-item outside review with controlled model results: preparation without a model call, partial failure and resume, original-number coverage, report switching, idempotent import, automatic arrivals preserving selection and Undo, and the real TeX/export/reopen workflow. `ME_TEST_EVIDENCE` selects the local evidence directory. `ME_FEEDBACK_FIXTURE` can select a private copy manifest for a local manuscript trial; do not include private fixtures or screenshots in a public checkout. No live model request is made by this harness.

### Saved wording choices and incoming reviews

`node --experimental-strip-types --test tests/saved-alternatives.test.ts tests/rejected-suggestions.test.ts tests/result-arrival.test.ts` covers choice drafts/reopening, schema migration, exact rejection filtering and current-switch arrival handling. The existing discussion and lifecycle tests cover the shared Undo and persistence machinery.

After building, run `node scripts/check-saved-alternatives.mjs --playwright-package /path/to/installed/playwright/package.json` for the native desktop workflow. Set `ME_TEST_EVIDENCE` to an isolated output directory. It uses synthetic text and controlled model replies, exercises the real IPC and saved review files, verifies Sol Low configuration, and captures screenshots. It makes no model-service requests and does not claim live latency measurements.

## Contextual comment surface

After building, run `node scripts/check-contextual-comments.mjs --playwright-package /path/to/playwright/package.json`. The isolated native test uses a synthetic paper and real TeX, with model calls disabled. It verifies contextual Changes/Clean/Edit, exact-span acceptance and Undo, discussion opt-in and reply preservation, hover/keyboard Details and review help, equal action buttons, aligned pane headers, narrow PDF controls, Classic/laptop access and paper reopening. It also checks neutral proposal previews and compares pane geometry, PDF scroll and PDF read counts while the outdated-passage warning appears and disappears. Set `ME_TEST_EVIDENCE` to retain screenshots/results outside the disposable run directory.


## Compact review and usage

`tests/review-convenience.test.ts` checks bounded display context without truncating the edit, broad-paste mapping through unchanged and repeated passages, stale protection, Undo/Redo, metadata persistence/retention and unknown-token/quota separation. `tests/codex.test.ts` checks real transport parsing with a fake local server: cumulative token notifications, timings, failure/cancellation records and account-limit reads without a thread or model turn.

After building, `node scripts/check-review-convenience.mjs --playwright-package /absolute/path/to/playwright/package.json` exercises an isolated Electron copy with synthetic text and controlled responses/catalog/limits. It covers compact/expanded Changes/Clean/Edit, exact acceptance/Undo after broad paste, direct model/effort/speed selection, quiet progress geometry, hover/focus help, usage history, quota refresh and recovery after reopening. Set `ME_TEST_EVIDENCE` for screenshots and the process-exit receipt. It makes no live model call and does not touch the normal profile.

For the macOS SWP compilation UI, run `node scripts/check-swp-compilation.mjs --playwright-package /path/to/playwright/package.json` after building. This isolated native check uses generated slides/BMP pixels and real TeX. It exercises one-click Compile, checked acceptance and Undo, Changes PDF, and a missing-image error with a compact dismissible panel. Model explanations are controlled; no live model request is made. Set `ME_TEST_EVIDENCE` to retain screenshots and a receipt outside its disposable run.

### Project folder access and waiting results

`tests/project-folder-access.test.ts` checks default-on recursive reading, unsaved-draft priority, per-paper opt-out, revocation, malformed settings and exclusion of symlink/outside/hidden/generated paths. `tests/result-arrival.test.ts` also covers bulk imports, duplicates, failed persistence and closing during a batch.

After building, run `node scripts/check-project-folder-access.mjs --playwright-package /absolute/path/to/playwright/package.json`. This isolated Electron test uses the real reader, IPC and recovery with controlled model responses. It checks Review and Side Chat access choices, Sources used, visible Add and Add all controls, preserved source/selection, and reopening. Set `ME_TEST_EVIDENCE` to keep screenshots and the process-exit receipt outside the disposable run. It makes no live model call and does not use the normal editor profile.

## Import and everyday workflows

`tests/text-import.test.ts` covers strict decoding, ambiguous choices, malformed Unicode, round-trip byte preservation, new-file-only saves, changed originals, LaTeX limitations and import cancellation. `tests/recent-projects.test.ts` covers bounded history, unavailable files, corrupted registries and recovery/rejection reasons across reopening. Renderer tests check one-step rejection Undo and paste draft preservation.

After building, run `node scripts/check-everyday-workflows.mjs --playwright-package /path/to/playwright/package.json`. This uses synthetic files and an isolated Electron profile for encoding previews, split menus, reasons, a long paste at a modest window size, feedback conversion entry, recent-project selection and unsaved recovery. Model replies and native file-dialog selections are controlled. Set `ME_TEST_EVIDENCE` to keep screenshots and the receipt outside the disposable run.
