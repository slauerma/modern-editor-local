# FAQ and troubleshooting

[Setup](SETUP.md) · [User guide](USER_GUIDE.md) · [Privacy](../PRIVACY.md)

## Can I open older text encodings?

Yes. Open the `.txt` or `.tex` file normally. Supported non-UTF-8 text gets a warning and a preview with an encoding choice, followed by **Save UTF-8 copy and open…**. ME keeps the original intact and refuses existing destination filenames. Strict local decoding and a byte-for-byte reverse check prevent silent replacement. Ambiguous encodings still need your visual check. Word/RTF, UTF-32, malformed Unicode and LaTeX declaring legacy input encodings are explicit limitations. See [opening files](USER_GUIDE.md#first-session).

## Where are my previous projects?

Use **Continue a project…** on Home or the filename arrow in an open project. The list shows up to 30 locally recorded files with full locations and dates. Reopening restores the paper's saved records and any applicable unsaved recovery. Earlier files not yet recorded must be opened once; moved files can be located with **Open another file…**. This is separate from **Continue review**, which controls the paper's Codex conversation.

## Does it run on Windows?

Yes. Build and start the native Windows editor from this fork. The setup guide covers the sample manuscript, Codex sign-in and MiKTeX configuration. [Build and launch](SETUP.md#4-install-build-and-launch) · [Compile the first paper](SETUP.md#windows-pilot)

## What works without an account or internet?

After installation, editing, prepared sample comments, text/version comparison, proposal PDF compilation, PDF review mode, recovery, Help, PDF reading/search, local reference previews, and compilation with installed TeX work locally. Changes PDF also offers **Build locally without Sol**. AI review, discussion, Codex Side Chat, Sol arrangement or visual checks, preamble generation, and conversion of outside feedback require your configured Codex service. The sample has prepared comments, but no prepared discussion replies.

## Does PDF mode accept the entire proposal when it opens?

No. **View → PDF mode** previews the whole proposed revision. Suggestions remain tentative until you accept them; rejected suggestions are retained in History. Save writes only the working draft, while PDF export writes the displayed snapshot. Faint gray identifies tentative inline edits in the viewer. Those live decision cues are not included in exports. See [PDF review mode](USER_GUIDE.md#pdf-review-mode).

## Build reports a missing Electron runtime or licence file

Run `node node_modules/electron/install.js` from the `windows` folder, then rebuild. The pinned Electron version downloads its binary on demand; `npm rebuild electron` alone does not install it. The build needs the runtime's complete licence notices as well as the JavaScript package. Follow the full [installation sequence](SETUP.md#4-install-build-and-launch).

## Codex works in Terminal. Why does the editor fail?

The editor normally uses its own pinned CLI, independently of Terminal or desktop-app versions. Open **File → Settings**, select **Editor-managed CLI**, run **Check setup**, and **Save settings**. In the `windows` folder, `npm run codex:version` checks that copy and `npm run codex:login` signs in to ME’s separate store if needed. You can also use **Settings → Sign in for ME…**; an existing ChatGPT sign-in is separate. A successful version check does not establish account access. For a deliberate custom installation, select **Custom executable** and choose its path. See [Codex setup](SETUP.md#3-configure-codex-if-you-want-ai-review).

If the error says **Codex review restrictions could not be verified**, no paper text was sent by that attempt. This build supports CLI **0.153.4**, **0.154.0-alpha.6.2**, **0.155.0-alpha.2.6**, **0.155.0-alpha.9.2**, **0.160.1**, **0.163.0** and **0.170.0** and verifies that inherited MCP servers are disabled before sending the request. Check the executable version and report a synthetic reproduction if that supported version still fails. A maintainer must rerun the configuration probe and review compatibility before enabling another version; removing the guard is not a setup fix. The check does not change your saved Codex settings.

If the error names an unsupported effort, choose an effort listed as supported in that error. If Fast mode was refused, turn **Fast mode** off in Actions for paper requests, or choose **Standard** in Side Chat’s **Speed** control for chat requests. You can also check the model’s access before retrying. The app reports an unsupported setting instead of silently substituting one. Authentication details belong in your own CLI configuration, never in a paper or shared bug report.

## How can I see or undo settings changes?

**Settings → Changed settings** lists values that differ from the installed defaults, with current and default values side by side. Reset one row or all settings in a named group, then use that group's Save button. **Undo reset** restores the previous values; save again if necessary. Closing Settings discards unsaved settings changes. Paper text, comments, authored instructions, reading positions, sign-in and existing debug records are preserved. Debug recording returns to off only when you save that reset. See [settings scopes](USER_GUIDE.md#changed-settings-and-defaults).

## Do I need to update the editor whenever Codex updates?

Desktop and global CLI updates do not affect **Editor-managed CLI**. Its exact version is locked with this editor release. Installing an editor update with changed dependencies may update the managed CLI after compatibility testing. Account access and service availability still depend on Codex.

If the managed binary is missing or its version mismatches, quit the editor and repeat the dependency/build steps in [Setup](SETUP.md#4-install-build-and-launch). Include npm's optional dependencies; do not use `--omit=optional`. The editor does not silently switch to a desktop or global copy.

## Can I ask about an error or the paper with a screenshot?

For questions about the editor, errors, or a paper, open **Codex Side Chat** (**Command+Shift+H**). It supports screenshots and optional error context. See the [chat guide](USER_GUIDE.md#ask-codex-side-chat-about-the-editor-or-paper). The ordinary searchable **Help** works offline; **Codex Side Chat** calls Codex when you send a question. Side Chat starts with **GPT-6.2 Sol · Extra high effort · Fast**, independently of the paper. Model, Effort and Speed choices you save in Side Chat are remembered across papers and restarts.

## What do effort, Fast mode, and answer length mean?

New reviews default to **GPT-6.2 Sol · Extra high (`xhigh`) effort · Fast**. Saved model and paper preferences still take precedence. Expand **Model: …** in Review to choose model, effort and speed; each change saves immediately. The same model selector is under **Actions → Settings and Check setup… → Codex model**, where changes need **Save settings**. The catalog shows supported options, and access is checked again when you send. A saved model that is no longer available is reported rather than silently replaced. Select **Codex default** to follow the CLI’s configured model.

**Actions → Codex effort** offers Low (`low`), Medium (`medium`), High (`high`), Extra high (`xhigh`), Max (`max`), and Ultra (`ultra`) when offered by the selected model. These request different reasoning efforts from the configured model; they do not promise a fixed thinking time or answer length. The choice is saved per paper. **Quick alternative** adds one saved wording using Sol at Low effort and local context. In a comment discussion, **Quick explanation** uses Sol at Low effort. Both Quick actions can read the nearby passage and its discussion. **Three alternatives** uses Sol at Medium effort. These shortcuts use GPT-6.1 Sol and the standard service tier and leave paper settings unchanged. **Think again** requests High effort, preserving a higher selected effort.

**Fast mode** separately requests faster service at increased usage, when the model/account supports it. It does not lower effort or change the selected model. Ask for “three concise comments” or “a shorter explanation” in your instructions when you want a shorter answer. Changing effort is not a verbosity control.

## Why did a whole-document review miss an included section?

The editor reviews the opened root file or the selected passage. It does not expand `\input` or `\include` automatically. Open a separate source file to review it directly, or use **Review → Paste material ▾ → Attach files…** to include selected reference excerpts. Attached source is context; comments still target the opened source. Check the request heading and preview.

## Can I import comments from elsewhere?

Yes. **Review → Paste material ▾ → Import comment JSON…** (also **Actions → Import JSON…**) loads prepared JSON locally, without a Codex request. This is the direct route for comments generated in Astra Pro or another model. Use the [generation prompt and workflow](USER_GUIDE.md#generate-comment-json), based on the exact current source. More than 30 comments are supported, within the 2,000-comment review limit and 10 MB import-file limit.

For a prose report or a different JSON format, **Actions → Import outside feedback…** saves it verbatim and uses Codex to convert it in batches. You can preview each request, add results as they arrive or inspect them first, and resume later. General or unmatched advice stays available. See the [outside-feedback guide](USER_GUIDE.md#turn-outside-feedback-into-comments). Attaching a report as context does not itself add comments.

Direct import accepts an object with a `comments` array or a bare array. A simple example is:

```json
{
  "comments": [{
    "id": "clarity-1",
    "title": "Shorten the sentence",
    "explanation": "Remove the unnecessary lead-in.",
    "original": "It follows that the allocation is monotone.",
    "replacement": "The allocation is monotone.",
    "packages": []
  }]
}
```

The `original` must match the source exactly; `before` and `after` text can disambiguate repeated passages. A `null` replacement is an author question; an empty string proposes deletion. JSON requires LaTeX backslashes to be escaped as `\\`. The [synthetic review fixture](../fixtures/sample/review.json) shows a fuller record tied to its sample paper. If an imported record specifies `rootFile`, it must name the open file; a different `sourceHash` requires placement confirmation. Import does not accept suggestions or overwrite the source.

## Can one imported comment contain several wordings?

Yes. Put an `alternatives` array on the same comment. Every option replaces the **entire** common `original` passage; use separate comments for different passages. For example:

```json
{
  "schemaVersion": 2,
  "comments": [{
    "id": "wording-1",
    "title": "Choose a shorter wording",
    "explanation": "Remove the unnecessary lead-in.",
    "original": "It follows that the allocation is monotone.",
    "replacement": "The allocation is monotone.",
    "alternatives": [
      {
        "label": "Concise",
        "reason": "State the property directly.",
        "replacement": "Allocation is monotone.",
        "packages": []
      },
      {
        "label": "Explicit",
        "reason": "Name the property explicitly.",
        "replacement": "The allocation has the monotonicity property.",
        "packages": []
      }
    ]
  }]
}
```

The main `replacement` is the initial wording. Omit it or use `null` to require a choice before acceptance. An empty option replacement means deletion. Each option may have an `id`, unique within that comment; import creates IDs when omitted. Labels and reasons are optional on import. Package lists belong to individual options. Use **Wording** to choose, use **Edit** to adjust that wording, then Accept or Preview. Each option's edits are kept when switching, and choosing a wording is undoable without changing the manuscript. **Quick alternative** adds one choice with Sol at low effort and nearby context; **Three alternatives** remains available in Discuss.

JSON imports enter Comments as pending suggestions. Decisions, rejection reasons, discussions and personal wording drafts belong to the local review and are restored when you reopen the paper.

There is a limit of 30 saved choices per comment, including the original suggestion. Reviews containing choices are saved as version 2. Older editor versions cannot open that review format; keep using the updated editor for these papers. Existing version-1 reviews remain supported. Importing the same file again may create duplicate comments.

## How do local attachments work?

Use **Review → Paste material ▾ → Attach files…**, then **Add reference folder…** or **Add reference files…**. The locations are remembered per paper. During a review or discussion, Codex can search and read eligible references as needed. **Sources used…** shows returned excerpts and search coverage. You can disable or remove a reference without deleting its files. Attaching is local; relevant text is sent to the configured service when Codex reads it during your request.

Up to 12 reference locations can be remembered. Reading uses at most 40 tool calls and 120,000 UTF-8 bytes of tool results per request. Folder inventory is limited to 100 eligible files, 500 entries and three nested levels; incomplete inventories are labelled. Hidden, linked, generated, sensitive-name and unsupported items are excluded. PDFs must be at most 20 MB and text files at most 2 MB. PDF searches cover 20 pages per call with a continuation; text extraction can miss scans or mathematical detail. There is no OCR or figure interpretation.

**Choose exact excerpts (optional)** retains the earlier page/line preview controls: up to eight files, 48,000 characters in total and 12,000 per file. These optional selections are session-only. They do not restrict additional reading from separately enabled remembered references; disable those locations when you want only the exact excerpts sent.

## How do I return to the home screen?

Choose **Actions → Close project**. For an unsaved draft, **Save file and close** writes the paper to disk. **Close with recovery copy** restores the unsaved text when you next open the same `.tex` or `.txt` file. For a saved paper, choose **Close and keep data**. Each choice preserves comments and reading position. A failed save or recovery write leaves the project open.

To clear this paper’s editing records instead, save first and choose **Review files to clear…**. Review the full paths, contents, dates, sizes and recovery archive location, then explicitly confirm. ME verifies an archive before removing any listed files. Source documents and exported PDFs stay; shared or unverified files are listed as kept. If anything changes after the preview, refresh it before confirming.

## Why does compilation ask about the paper folder?

Above **50 MB or 500 files**, a deterministic local dependency check identifies the required inputs so unrelated archives need not be copied. The actual input cap is **200 MB / 2,000 files**, including explicit selections. For computed filenames, **Prepare file-list request…** shows a bounded request preview and **Ask Codex for a file list** explicitly sends it. Missing files and unsupported paths get a direct error instead; file-list assistance cannot repair them. Inspect the proposed list before **Compile selected files**. Unknown or unsafe paths are rejected, and unresolved dependency commands prevent checked acceptance even if a PDF is produced. If the required inputs exceed the cap, reduce those resources or use another compilation route. See [large-folder compilation](USER_GUIDE.md#compile-a-paper-in-a-larger-folder).

## Can I accept several suggestions together?

Choose **Details → Accept all applicable (N)** in the Comments pane. The count includes pending, current replacements that match the source exactly and do not overlap. Questions, stale or ambiguous suggestions, overlapping proposals and Later comments stay for individual review. The editor compiles the combined draft once before applying the eligible batch. One Undo restores its source changes and review decisions; Save remains separate. A candidate with warnings may pause for the explicit override described below.

## What is the difference between Reject, Skip and Resolve?

**Reject** or **Shift+R** moves the current comment into History without changing the source; Undo restores it. Later reviews can read rejected suggestions and author reasons in `review-decisions.md`, and automatic review/feedback integration suppresses exact repeated proposals. Different advice on the same passage is allowed; paraphrased repeats are not guaranteed to be caught. Reopen a rejected comment in History to reconsider it. **Skip** or **Shift+S** advances while leaving the comment pending. **Resolve** separately records that you have addressed an author question. **Accept** or **Shift+A** applies without compiling and advances. **Accept → Accept & compile** checks compilation first. The Reject arrow records an optional preset or custom reason. Hover over the buttons for these key hints; the shortcuts work from comment controls outside typing fields. **Option+Backspace** still rejects a suggestion or resolves an author question.

## How do I reject all remaining comments together?

In the Comments pane, choose **Details → Reject all remaining (N)**. This rejects the current pending batch without changing the source, even when passages cannot be matched. Rejected comments stay in **History** with their discussions; Later comments and earlier history are retained. One **Undo** restores the batch; comments arriving afterward retain their own status through Undo and Redo. You can also reopen individual rejected comments from History. **Accept all applicable (0)** is disabled when no suggestions can be applied safely; rejection still works.

## Can I save the LaTeX diff?

Yes. Open **⋯** in Changes PDF or PDF mode and choose **Save Changes PDF…**. It saves the displayed comparison, including an older snapshot, without another compilation or Sol request. **Save comparison LaTeX…** saves its generated `.tex` source to a new file; it never overwrites the manuscript. Figures, bibliography and other project resources are not copied. The exported PDF keeps the printed revision markup, but interactive comment buttons, explanations and tentative gray cues stay in the editor.

## A question refers to wording I have rewritten

Select the current passage and choose **Link question to current selection** on the question card. It preserves **Earlier wording** and the discussion, shows the newly linked passage, and can be undone without changing the source. Earlier proposed alternatives remain readable; a fresh proposal is needed for the new passage. You may instead discuss or resolve the question as it stands.

This action is available only for questions without a replacement. Replacement suggestions still require the exact original words before **Attach to selected text** can enable acceptance.

## Why is acceptance disabled, or why did its compile check fail?

Acceptance is blocked if the original passage is missing, ambiguous, or needs confirmation. **Repair anchors** beside the warning, or in **Comments → Details**, checks affected comments together using Sol with High effort and Fast mode. It matches unchanged original words to their intended context without editing the source, changing suggestions or accepting them. One **Undo** restores the batch. Anchor repair can run alongside a review or Side Chat. **Stop anchor repair** cancels only that repair. If the source changes while it runs, its old result is not applied.

Uncertain matches stay flagged. If you edit the source while repair runs, its results are not applied; run it again against the new draft. You can still select the exact original words and choose **Attach to selected text**, or request a fresh review if you have rewritten them.

**Accept & compile** and **Accept all applicable suggestions** check the candidate before changing the draft. A successfully generated PDF can still have undefined citations or references, duplicate labels, or missing characters (glyphs). The editor explains these acceptance warnings and preserves the unchanged draft while you inspect **View candidate PDF** and **Build details**.

When compilation succeeded and its inputs are verified, **Apply despite warnings** lets you apply the checked candidate deliberately. It rechecks the source, suggestions and compilation inputs before applying; changed state requires another compile. Failed compilation and unverified inputs never offer this override. The warning check does not compare against an earlier build, so it may pause for warnings that already existed before the suggestions.

Ordinary **Accept** skips the build check for an individual suggestion while retaining source-placement guards. Acceptance changes the editor buffer and is undoable; Save is separate. Neither compilation nor a Codex review establishes mathematical correctness.

## Why is the PDF old or not jumping to my comment?

Typing and ordinary **Accept** do not automatically compile. An **Earlier PDF** reflects an earlier source snapshot. Unchanged passages can still be located when matching is unambiguous; changed passages may require **Compile and show**. A failed build preserves the previous successful PDF.

Open **PDF options (⋯) → Follow selected comments** to enable automatic following. Automatic following leaves a hidden preview closed and pauses for candidate previews. Uncertain comment placement needs confirmation first. Preamble text, comments, and some macro-generated material have no useful typeset location; try nearby prose. **Command-click** a PDF passage, or use **right-click → Show in LaTeX**, to jump back to the corresponding source line. Changed or ambiguous lines require a fresh compile; included-file passages are reported rather than opened as the root source. **Back** returns to the previous reading position. See [PDF/source navigation](USER_GUIDE.md#read-the-corresponding-pdf-passage) for the snapshot popup used in PDF mode.

## How do I read or search several PDF pages?

Scroll continuously through the PDF, or use its page field and arrows. **Find** searches the text of the displayed PDF. Enter/down goes to the next highlighted match; Shift+Enter/up goes back. Escape closes search. Older and candidate PDFs are labelled and search their own contents.

Matches arrive while pages are indexed. **Stop** pauses indexing; **Continue indexing** resumes. Search reports incomplete results and limits: up to 1,000 pages, five million extracted characters, and 2,000 matches. Narrow the query if needed. The reader supports up to 5,000 pages. Images and scanned text are not searched, and PDF extraction may not preserve mathematical notation or reading order exactly.

## A compile fails on this machine. What should I check?

1. Try compiling the synthetic sample. If that also fails, check the compiler path in Settings. Choose `pdflatex.exe` for MiKTeX on Windows or `latexmk` for MacTeX and TeX Live. See [Setup](SETUP.md).
2. Check **LaTeX engine** in Actions and read **Build details** and its build output. The displayed output is bounded and may omit earlier lines. Select source-line diagnostics to find the problem where available.
3. Keep bibliography files, figures, and local styles in the paper folder with relative paths. Linked or external project resources need a self-contained copy. The app disables shell escape and `latexmkrc` startup scripts, so workflows that require them need another compilation route or an adjusted paper.
4. Supply missing packages, fonts, and custom definitions. A pasted paragraph can use **Add preamble…**, but source-body errors or conflicting existing definitions can require manual work.

`tcilatex.tex` is bundled for Scientific Word/WorkPlace source and supplied inside build snapshots when the paper has no root-level copy. In large folders, an exact copy of the bundled support library is recognized automatically. On macOS, Windows drive and Parallels `//Mac/…` graphics-path fallbacks do not block compilation when local figures resolve the references. Ordinary BMP figures referenced by literal `\includegraphics` commands are converted to PNG in the temporary build automatically, preserving display dimensions. The source, SWP metadata and original images are unchanged. Windows-only or missing figures and Scientific Word graphics specials still require attention. The Windows pilot converts ordinary uncompressed indexed and 24-bit BMPs inside the build copy. For another BMP encoding, use a PNG or PDF copy of the figure. A working Mac compile does not establish a Windows/SWP round trip.

## Does Save happen automatically?

**Save writes the opened source file.** Automatic recovery stores the unsaved buffer separately; comments, proposals, and discussion are also saved separately. Compile can use unsaved text. Recovery writes can be delayed or fail on slow or unavailable storage, so they are an additional safeguard rather than a replacement for Save and ordinary backups.

**Use this wording** changes only the proposal. **Accept** changes the draft. **Save** writes the source. These are separate steps.

## Where is my new draft?

**New blank draft** and **New draft** ask you to choose a new `.tex` file outside the editor checkout. Save writes that file. Existing files are never overwritten by the new-paper action.

Samples live in managed application storage outside the checkout. **Settings → Storage and supported Codex version** shows its location. Upgrading an older checkout copies verified managed papers and saved state from its `.runtime/`, preserving the old originals; see [update instructions](SETUP.md#launch-again-or-update).

To place the source elsewhere, use **Actions → Export source…**, choose a new filename, and then **Open paper…** to open that exported copy. Export never overwrites an existing file and does not switch the current document. It exports only source, not comments, bibliography, figures, or saved versions. The original draft and its review remain in their original location.

## Where are comments and previous versions stored?

Each `.tex` or `.txt` filename has its own state under `.modern-editor/documents/<document-id>/` beside the paper. It includes `review.json`, settings, reading state, recovery, comparison baselines, source backups, and saved outside feedback. Comments are never inserted into the LaTeX. Different root files in one folder can coexist; a renamed copy starts with separate state. Moving the whole folder with its hidden `.modern-editor` folder preserves that state.

Back up the paper folder with its dependencies and hidden state. Recovery and discussion files can contain manuscript text, so sharing the whole folder also shares that material. See [Privacy](../PRIVACY.md).

## How do I recover after a crash or an external edit?

Reopening normally restores recoverable unsaved work when its source revision matches. Conflicting recovery records are retained for inspection. If opening fails or versions conflict:

1. Preserve the paper and its `.modern-editor` folder. If the current buffer is visible, use **Export source…** to keep a new copy before reloading anything.
2. Choose **Actions → Recover source…**, select the paper, and inspect the labelled source versions. You can also do this from the home window. If an interrupted Windows Save left the original filename missing, select the paper’s `.modern-editor/documents/<document-id>/document.json`. A Windows Save error gives the exact path when available. The recovery window includes any readable draft or displaced source from that Save.
3. To keep a source copy, choose the text you need and **Export selected source…** to a new filename. The copy contains the manuscript text. Comments, decisions, notes and Side Chat stay with the original paper.
4. If a damaged review prevents opening the original paper, start from Home and inspect the same paper. **Restore verified review** appears when a current recovery record matches its manuscript and identifies one complete review. The panel shows the comment and decision counts and whether reopening will also restore an unsaved draft. Choosing Restore archives the damaged bytes, shows the archive path, and restores the verified review to the original paper. Open that paper to continue. If the current records disagree, the panel explains the conflict and preserves both versions.

Recovery can inspect readable disk text, session/save records, archived conflicting recovery, and verified source backups. It cannot reconstruct records that were never written or are unreadable. If another editor changed the disk file, normal Save blocks overwriting it; preserve your buffer, inspect the disk version, and use **Reload disk** only once you have accounted for your edits. Undo lasts only for the current session; retained versions and recovery are the routes to earlier text after reopening.

## How do I control storage?

Review records and their complete recovery envelopes have a **32,000,000-byte JSON limit**, including UTF-8 characters, escaping, source text, and metadata. An update that would exceed it is rejected, and discussion history is never silently shortened to fit. Use **Export source…** to preserve your current text if a large review reaches the limit. Oversized or corrupt records may need manual recovery.

In the comparison column's version picker, choose **Saved versions…** and expand **Storage for this folder**. **Compare versions… → Save history…** provides the same controls. The default 50 MB target covers managed automatic source backups across the folder's `.tex` and `.txt` documents. Repeated saves of identical text reuse a copy. Lowering the target or a successful Save can prune older unprotected versions. Protected originals, current/previous checkpoints, and versions required for recovery or the pinned baseline can exceed the target. **Delete version…** refuses protected copies.

The target does not cover comments, outside feedback, recovery archives, comparison archives, or PDF build caches. **Actions → Clear older builds** removes eligible compilation caches owned by the current paper. It preserves source and source-recovery records. Keep application storage and legacy `.runtime/` copies if they contain papers you need.

The original paste, pre-review drafts and named comparison checkpoints are retained separately, up to 1,000 per paper and 2 MB of source text each. Section reviews of the same draft share one checkpoint. Reaching a limit or failing to save a required checkpoint stops the new request with an error; earlier versions are preserved. These checkpoints are local and retaining them does not send a model request.

If Save reports that version history needs attention, the source was saved but history maintenance is paused. Keep the affected metadata and backups for inspection; automatic pruning and manual version deletion stop while protection records cannot be verified. Repeated unchanged Saves reuse a recovery archive as well as a source backup.

## How should I report a problem?

Use **Settings → Copy setup details** for the editor, operating system, Codex and TeX versions with check status. The copied summary excludes manuscript text, file paths and account details; expand **Copied setup details** to inspect it. Help, Settings and the native About window identify the editor version, currently **1.9.0**.

Add the exact action and error, whether the synthetic sample reproduces it, your Node version (`node --version`), and the editor commit if known. A small synthetic `.tex` example is most useful. Inspect logs, screenshots, and `.modern-editor` records before sharing: they may contain source, discussion, or local paths. Do not include authentication tokens or account configuration. The [testing guide](../TESTING.md) separates offline checks from optional live Codex requests.

## Does Changes PDF work with Beamer?

It supports ordinary wording edits inside literal frames, bullets, blocks and columns. It keeps slide structure and uses inline revision markup. Dense slides can overflow when deleted wording is shown: inspect the warning and use Clean paper, or compare Original and Proposed revision in PDF mode. Unsupported changes are explicitly listed on comparison-notes slides when a marked comparison is available; Text diff always has the exact changes. See [Beamer slides](USER_GUIDE.md#beamer-slides) for limits and navigation.

## Where can I see response times and usage?

Open **Actions → Usage & speed…** or the same button in Settings. The local request history shows total time, first-answer delay, model/effort/speed, outcomes and tokens reported by Codex. Recording is enabled by default, retains 1,000 requests and excludes prompt/reply text. It begins with this update and does not replace optional debugging. Missing token data is shown as unavailable. **Refresh account limits** reads account-wide limits separately; those include use outside this editor and are not inferred from token counts.

It also records time to the first saved comment batch. **Add suggestions as they arrive** lets you decide those suggestions before the request finishes. Compare similar tasks before changing effort settings; an individual faster run does not establish a general speed advantage.

## Can I review just my recent revisions?

Choose **Review → Reviewing → Changes since…**, then use the adjacent version picker. Deletions and surrounding context are included. Codex can read the wider draft, but replacement suggestions stay inside the displayed change contexts; broader concerns become questions. Use **Whole document** for a whole-paper review.

## How do I clear old editing jobs?

Use **Settings → Data & cleanup**. Choose old temporary builds or selected papers' editing records, inspect every file and confirm. ME verifies a dated recovery archive before removal. The open paper, source files, figures, exports, global settings and sign-in are kept. Shared diagnostics and CLI history are outside this cleanup. See [Data & cleanup](USER_GUIDE.md#data--cleanup) for details and limits.

## Why is a small suggestion showing less surrounding text?

The comment starts with the changed sentence and nearby sentences. **More context** expands toward the paragraph; **Clean** and **Edit** still retain the full replacement. Displaying less context never shortens an accepted edit. A changed source quotation still needs confirmation before acceptance.

## Can Codex read my paper folder? Does a new review continue the previous chat?

The initial prompt contains your request, scope and essential rules. Codex reads `current-draft` (including unsaved edits), `paper-instructions.md`, `review-decisions.md` and relevant history through ME’s existing tools. These are read-only views of existing storage, not new files or a separate memory system. History has a searchable index and individual exchanges; old prompts/drafts are not prepended to answers. Reading still sends the returned text to the configured Codex service. It is not a guarantee of faster or cheaper review.

Ordinary reviews and discussions can read the current unsaved draft and, by default, supported documents in its folder and subfolders. Turn off **Codex can read this folder** in Review or Context to limit automatic folder access. No manual attachment is needed for the current folder. Other reference locations remain separately controlled. Access does not mean the whole folder is read or uploaded; **Sources used** records the excerpts actually returned. Quick explanation and Quick alternative read the nearby passage and the selected comment’s discussion.

**Review → Continue review** resumes the active paper conversation, including ordinary comment discussions. Each request points to the current unsaved snapshot and readable instructions, decisions and history; it does not embed them in the prompt. The arrow beside Continue review offers **Use a fresh conversation**; **Start fresh review** then starts separately and preserves earlier history for inspection. Rejection reasons are optional under the **Reject** arrow or **Comments → Details**; no reason is inferred from a model explanation. A paper Side Chat question sent with paper context shares its answer with the review conversation active when you send it. See [Continue or start a fresh review](USER_GUIDE.md#continue-or-start-a-fresh-review).

## How do I reuse an earlier review request?

Open **Review → More options → Review history**, select an exchange, then **Use these instructions again**. The full instruction is copied into the current form. Your current draft, scope and model choices stay in place; nothing is sent until **Start review**. Raw request data is under **Technical details**.

## What survives a stopped or failed review?

Earlier retained suggestions and accepted edits remain. Expand the bottom summary to inspect saved suggestions and open waiting results for that request. Add them locally without another model call; this does not accept them. An unsuccessful recovery write or receipt leaves the result available to retry. **Saved** in this summary refers to suggestions, not the manuscript file.


### A review says its conversation cannot be resumed. What should I do?

Choose **Reconnect review** in the message, or open **Review → arrow beside Continue review → Reconnect review**. This prepares a new ME-owned Codex session using your saved review history. Your source, comments, decisions and instructions are kept. Press **Continue review** when ready. No locks are deleted and other applications are left alone.

After upgrading from the former shared Codex store, also sign in once through **Settings → Sign in for ME…**. Reconnection gives Codex readable earlier exchanges; it does not transfer the previous runtime’s hidden model state. A deliberately fresh assessment is still available through **Use a fresh conversation**.
