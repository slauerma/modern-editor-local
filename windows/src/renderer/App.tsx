import { commandKey, optionKey } from './keyboard-labels.ts';
import { latexReferences } from './latex-references.ts';
import { ReviewControls } from './ReviewControls.tsx';
import { defaultReviewSettings } from '../shared/codex-options.ts';
import { CloseProjectDialog } from './CloseProjectDialog.tsx';
import { SplitButton } from './SplitButton.tsx';
import { RecentProjects } from './RecentProjects.tsx';
import { TextImportDialog } from './TextImportDialog.tsx';
import { TextImportFlow } from './text-import-flow.ts';
import type { TextImportPreview } from '../shared/text-import.ts';
import { changedReview } from '../shared/changed-review.ts';
import { DataCleanupPanel } from './DataCleanupPanel.tsx';
import type { CleanupPapers, CleanupMode, CleanupPreview } from '../shared/project-cleanup.ts';
import { ComparisonPicker } from './ComparisonPicker.tsx';
import type { ComparisonVersion } from '../shared/contracts.ts';
import { UsagePanel } from './UsagePanel.tsx';
import { PaperEffortControl, ReviewModelButton } from './PaperEffortControl.tsx';
import { traceInteraction } from './debug-interactions.ts';
import type { ReplyAction, PaperReviewSettings, ReviewRequest } from '../shared/contracts.ts';
import { OutlineDialog } from './OutlineDialog.tsx';
import { SourcePeek, type SourcePeekValue } from './SourcePeek.tsx';
import { NavigationHistory } from './navigation-history.ts';
import type { OutlineEntry } from '../shared/document-outline.ts';
import { FilesPanel } from './FilesPanel.tsx';
import { useDialogFocus } from './use-dialog-focus.ts';
import './classic-view.css';
import { defaultEditPreferences, paperGuidance } from '../shared/paper-guidance.ts';
import { HelpChatDrawer } from './HelpChatDrawer.tsx';
import { editorAuthor, predecessorCredit } from '../shared/editor-credits.ts';
import { ReviewProgress } from './ReviewProgress.tsx';
import { CommentUpdates } from './CommentUpdates.tsx';
import { reviewPresets } from '../shared/review-presets.ts';
import { chatCommentForDraft, chatComments, newChatComments, type ChatInput, type ChatTurn } from '../shared/help-chat.ts';
import { ReferencePanel, SourcesUsedPanel } from './ReferencePanel.tsx';
import { ProjectFolderControl } from './ProjectFolderControl.tsx';
import { BuildPreparationPanel } from './BuildPreparationPanel.tsx';
import { QuestionPassage } from './QuestionPassage.tsx';
import { linkQuestionToSelection, locate } from '../shared/review.ts';
import { acceptanceWarning, bulkAcceptancePlan } from '../shared/acceptance.ts';
import { dismissPendingComments, applyProposals } from './editor-state.ts';
import type { BuildInputLimits, BuildInputPreparation } from '../shared/contracts.ts';
import type { BuildInputHelpPreview } from '../shared/build-input-help.ts';
import type { ReferenceState } from '../shared/references.ts';
import './workspace-panels.css';
import { AttachmentPanel } from './AttachmentPanel.tsx';
import { attachmentPromptContext, type AttachmentPreview } from '../shared/attachments.ts';
import { FeedbackPanel } from './FeedbackPanel.tsx';
import { feedbackComments, type FeedbackRecord } from '../shared/feedback.ts';
import { feedbackBatchContext, type PrepareFeedback } from '../shared/feedback-batches.ts';
import { SettingsPanel } from './SettingsPanel.tsx';
import { HelpPanel } from './HelpPanel.tsx';
import { sourcePosition, restoreSourcePosition, restoringWorkspace, LatestTask } from './workspace-state.ts';
import { defaultWorkspace, workspaceSchema, type WorkspaceState } from '../shared/contracts.ts';
import { reviewShortcut } from './review-shortcuts.ts';
import { resolveLayout } from './workspace-layout.ts';
import { PendingChats } from './PendingChats.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Compartment, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, drawSelection, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, historyKeymap, undo, redo, undoDepth, isolateHistory } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, defaultHighlightStyle, bracketMatching } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { commentSchema, type BufferInput, type Build, type Comment, type Engine, type Project, type Review, type SourceRecovery } from '../shared/contracts.ts';
import { preambleContext, preambleChanges } from '../shared/fragment-preamble.ts';
import { captureContext, changedText, commentVisible, discussionMessage, historyCommentId, mergeComments, nextCommentId, proposalChanges, reattachComment, replyFields, visibleCommentId } from '../shared/review.ts';
import { ProposalPreview } from './ProposalPreview.tsx';
import { ReadableArea } from './ReadableArea.tsx';
import { WordingChoices } from './WordingChoices.tsx';
import { selectWording, useDiscussionWording } from '../shared/alternatives.ts';
import { DiscussionMessage } from './DiscussionMessage.tsx';
import { applyProposal, commentsField, initialState, loadComments, alterComments, patchComments, validateReviewTransaction } from './editor-state.ts';
import { PdfPane, type PdfPaneHandle, type PdfSourcePoint } from './PdfPane.tsx';
import { ChangesPdfPane } from './ChangesPdfPane.tsx';
import { PdfReviewMode, type PdfReviewExports } from './PdfReviewMode.tsx';
import { pdfReviewPlan, type PdfReviewSession } from './pdf-review-plan.ts';
import { TextDiffPane, type TextDiffPaneHandle } from './TextDiffPane.tsx';
import { documentMode, documentModeNotice, type DocumentMode } from '../shared/document-mode.ts';
import { proposalPreview, proposalSignature, pdfPreviewProblem, type ProposalPreview as PreparedPreview } from '../shared/proposal-preview.ts';
type PreviewState = { requestedAt?: number; projectId: string; commentId: string; source: string; candidate: PreparedPreview; engine: Engine; state: 'building' | 'ready' | 'unavailable'; reason?: string; build?: Build; jump?: PdfJump };
import { sourceMatch } from './source-search.ts';
import { RecoveryWriter } from './recovery-writer.ts';
import { WorkGate } from './work-gate.ts';
import { ComparePane, type ComparisonPosition } from './ComparePane.tsx';
import type { Baseline, Effort, WaitingResult } from '../shared/contracts.ts';
import { ResultInbox } from './result-inbox.ts';
import { WaitingResults } from './WaitingResults.tsx';
import { alternativesQuestion, quickAlternativeQuestion, deeperQuestion, quickQuestion, replyContext, reviewContext } from '../shared/codex-context.ts';
import { SectionReview, reviewSections, type SectionProgress, type SavedSectionReview } from '../shared/section-review.ts';
import { CommentOverview } from './CommentOverview.tsx';
import { ActionMenu } from './ActionMenu.tsx';
import { ReviewConversationControl } from './ReviewConversationControl.tsx';
import { ReviewOutcomeSummary } from './ReviewOutcomeSummary.tsx';
import type { ReviewOutcome } from '../shared/review-outcome.ts';
import { RejectionReason, rejectionReasons } from './RejectionReason.tsx';
import type { ReviewMode } from '../shared/review-conversation.ts';
import { CommentDetails, InfoHint } from './CommentDetails.tsx';
import { anchorRepairPatches, needsAnchorRepair, prepareAnchorRepair, type AnchorRepairResult } from '../shared/anchor-repair.ts';
import { PaneDivider } from './PaneDivider.tsx';
import type { PdfJump, PdfPosition } from './pdf-position.ts';
type NavigationBookmark = {
  source: WorkspaceState['source']; pdfBuildId?: string; pdf: PdfPosition;
  layout: WorkspaceState['layout']; compactTab: WorkspaceState['compactTab']; classicSurface: 'source' | 'pdf';
  pdfOpen: boolean; compareOpen: boolean; pdfReview: boolean; representation: 'pdf' | 'text' | 'changes';
};
type PdfTarget = { projectId: string; text: string; from: number; to: number };

const selectComment = StateEffect.define<string | null>();
const activeField = StateField.define<string | null>({ create: () => null, update(value, tr) { for (const e of tr.effects) if (e.is(selectComment)) value = e.value; return value; } });
const highlights = ViewPlugin.fromClass(class {
  decorations;
  constructor(view: EditorView) { this.decorations = this.make(view); }
  update(u: { view: EditorView; docChanged: boolean; transactions: readonly Transaction[] }) { if (u.docChanged || u.transactions.some(t => t.effects.length)) this.decorations = this.make(u.view); }
  make(view: EditorView) { return Decoration.set(view.state.field(commentsField).filter(c => c.decision === 'open' && c.to > c.from && c.to <= view.state.doc.length).map(c => Decoration.mark({ class: `review-mark ${c.id === view.state.field(activeField) ? 'review-active' : ''} ${c.validity !== 'current' ? 'review-stale' : ''}` }).range(c.from, c.to)), true); }
}, { decorations: v => v.decorations });
const errorText = (e: unknown) => (e instanceof Error && e.name === 'ZodError' ? 'This review change exceeds a size/count limit or contains invalid data. The existing review was kept.' : e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': Error: /, '');

function BulkAcceptButton({ text, comments, disabled, isText, accept }: { text: string; comments: Comment[]; disabled: boolean; isText: boolean; accept(): void }) {
  // Detailed counts are needed only while this control is visible.
  const plan = useMemo(() => bulkAcceptancePlan(text, comments), [text, comments]);
  return <button disabled={disabled || !plan.ids.length} title={`${isText ? 'Apply without compiling.' : 'Compile once, then apply.'} ${plan.leftPending} other comments remain pending. One Undo restores all changes.`} onClick={accept}>Accept all applicable ({plan.ids.length})</button>;
}
export function App() {
  const [pdfReview, setPdfReview] = useState(false), [pdfSession, setPdfSession] = useState<PdfReviewSession | null>(null);
  const [pdfReviewBuilds, setPdfReviewBuilds] = useState<string[]>([]);
  const [pdfReviewExports, setPdfReviewExports] = useState<PdfReviewExports | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [closeProjectOpen, setCloseProjectOpen] = useState(false);
  const [recentProjectsOpen, setRecentProjectsOpen] = useState(false);
  const [pasteRequest, setPasteRequest] = useState(0);
  const [textImportPreview, setTextImportPreview] = useState<TextImportPreview | null>(null);
  const textImport = useRef<TextImportFlow | null>(null);
  if (!textImport.current) textImport.current = new TextImportFlow(window.editor, setTextImportPreview);
  const cleanupActive = useRef(false);
  const [dataCleanupOpen, setDataCleanupOpen] = useState(false);
  const [changesExport, setChangesExport] = useState<{ id: string; label: string } | null>(null);
  const [helpChatOpen, setHelpChatOpen] = useState(false);
  const [chatBusy, setChatBusy] = useState(false), [chatStatus, setChatStatus] = useState('Ready');
  const [autoAddComments, setAutoAddComments] = useState(true);
  const autoAddRef = useRef(true); autoAddRef.current = autoAddComments;
  const [feedbackContextId, setFeedbackContextId] = useState<string | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false), [helpOpen, setHelpOpen] = useState(false), [feedbackOpen, setFeedbackOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [reviewControlBusy, setReviewControlBusy] = useState(false), [reviewControlsReady, setReviewControlsReady] = useState(true);
  const [settingsSection, setSettingsSection] = useState<'model' | undefined>();
  const [helpQuery, setHelpQuery] = useState('');
  const [attachmentsOpen, setAttachmentsOpen] = useState(false), [attachmentPreview, setAttachmentPreview] = useState<AttachmentPreview | null>(null);
  const attachmentReturnReview = useRef(false);
  const [referenceState, setReferenceState] = useState<ReferenceState>({ roots: [], notices: [] }), [sourcesOpen, setSourcesOpen] = useState(false);
  const [folderAccessBusy, setFolderAccessBusy] = useState(false);
  const folderAccessOperation = useRef(false);
  const [project, setProject] = useState<Project | null>(null), [text, setText] = useState(''), [savedText, setSavedText] = useState('');
  const [docMode, setDocMode] = useState<DocumentMode>('latex'), [representation, setRepresentation] = useState<'pdf' | 'text' | 'changes'>('pdf');
  const language = useRef(new Compartment());
  const [changeEvents, setChangeEvents] = useState({ accepted: 0, saved: 0 });
  const [sessionText, setSessionText] = useState(''), [comparisonBase, setComparisonBase] = useState<'session' | 'pinned'>('session');
  const [preview, setPreview] = useState<PreviewState | null>(null), previewJob = useRef<{ cancelled: boolean } | null>(null);
  const previewCache = useRef<PreviewState | null>(null);
  const [previewInspection, setPreviewInspection] = useState<{ buildId: string; status: 'checking' | 'valid' | 'changed' | 'unavailable' } | null>(null);
  const [previewPosition, setPreviewPosition] = useState<PdfPosition>({ page: 1, zoom: 1 });
  const [inspection, setInspection] = useState<{ id: string; next: string | null } | null>(null);
  const [comments, setComments] = useState<Comment[]>([]), [activeId, setActiveId] = useState<string | null>(null);
  const comparisonReasonsKey = useMemo(() => JSON.stringify(comments.filter(c => c.decision === 'applied' || c.id === preview?.commentId)
    .map(c => [c.id, c.explanation, c.replacement, c.draft, c.appliedText, c.messages])), [comments, preview?.commentId]);
  const [status, setStatus] = useState('Ready'), [notice, setNotice] = useState(''), [error, setError] = useState('');
  const [busy, setBusy] = useState(false), [pdfOpen, setPdfOpen] = useState(false), [build, setBuild] = useState<Build | null>(null), [lastAttempt, setLastAttempt] = useState<Build | null>(null), [pdfText, setPdfText] = useState(''), [dependencyStale, setDependencyStale] = useState(false);
  const [inputInspection, setInputInspection] = useState<'valid' | 'changed' | 'unavailable' | null>(null);
  const [buildRetry, setBuildRetry] = useState<{ id: string; preparation: BuildInputPreparation; source: string; candidate: string; acceptId?: string; acceptIds: string[]; comment: string } | null>(null);
  const [warningAcceptance, setWarningAcceptance] = useState<{ projectId: string; source: string; candidate: string; ids: string[]; comments: string; build: Build } | null>(null);
  const approvedBuildInputs = useRef<string[] | undefined>(undefined), buildHelpEpoch = useRef(0);
  const [engine, setEngine] = useState<Engine>('pdflatex'), [showHistory, setShowHistory] = useState(false), [notesOpen, setNotesOpen] = useState(false), [canUndo, setCanUndo] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false), [commentsHidden, setCommentsHidden] = useState(false);
  const [reviewScope, setReviewScope] = useState<'document' | 'selection' | 'changes'>('document');
  const reviewChanges = reviewScope === 'changes';
  const [reviewSelection, setReviewSelection] = useState<{ from: number; to: number } | null>(null);
  const [reviewNeedsReconnect, setReviewNeedsReconnect] = useState(false), [reviewConnectionVersion, setReviewConnectionVersion] = useState(0);
  const [reviewOptionsOpen, setReviewOptionsOpen] = useState(false), [reviewHasConversation, setReviewHasConversation] = useState(false);
  const [reviewHistoryUnavailable, setReviewHistoryUnavailable] = useState(false);
  const [codexTask, setCodexTask] = useState('review');
  const [aiBusy, setAiBusy] = useState(false), [reviewOpen, setReviewOpen] = useState(false), [instructions, setInstructions] = useState<string>(reviewPresets[0].instructions);
  const reviewOpener = useRef<HTMLButtonElement | null>(null), reviewType = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    if (!reviewOpen) return;
    reviewType.current?.focus({ preventScroll: true });
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !(event.target instanceof Element)) return;
      const panel = reviewType.current?.closest('[role="dialog"]');
      if (!panel?.contains(event.target) && !view.current?.dom.contains(event.target)) return;
      event.preventDefault();
      const disclosure = event.target.closest('details[open]');
      if (disclosure && panel?.contains(disclosure)) {
        disclosure.removeAttribute('open');
        disclosure.querySelector('summary')?.focus();
      } else closeReviewForm();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [reviewOpen]);
  const [reviewMode, setReviewMode] = useState<ReviewMode>('continue');
  const nextReviewMode: ReviewMode = reviewHistoryUnavailable ? 'fresh' : reviewMode;
  const [rejectionTarget, setRejectionTarget] = useState<string | null>(null);
  const [localEditsOnly, setLocalEditsOnly] = useState(true), [preserveVoice, setPreserveVoice] = useState(true);
  const [guidanceOpen, setGuidanceOpen] = useState(false), [savedPreferences, setSavedPreferences] = useState(defaultEditPreferences());
  const guidanceDialog = useRef<HTMLElement>(null);
  useDialogFocus(guidanceDialog, () => setGuidanceOpen(false), { open: guidanceOpen });
  useEffect(() => { traceInteraction('viewer-mode', { mode: representation }); }, [representation]);
  const [discussionBusy, setDiscussionBusy] = useState(false), discussionLock = useRef(false);
  const [anchorRepairBusy, setAnchorRepairBusy] = useState(false);
  const [anchorRepairStatus, setAnchorRepairStatus] = useState('');
  const anchorCancelEpoch = useRef(0);
  const [anchorRepairReport, setAnchorRepairReport] = useState<{ projectId: string; text: string; unresolved: AnchorRepairResult['unresolved'] } | null>(null);
  const [preambleBusy, setPreambleBusy] = useState(false), preambleRun = useRef<{ cancelled: boolean } | null>(null);
  const buildRun = useRef<{ cancelled: boolean } | null>(null);
  const codexCancelEpoch = useRef(0);
  const [locked, setLocked] = useState(false), [recovery, setRecovery] = useState<SourceRecovery | null>(null), [recoveryChoice, setRecoveryChoice] = useState(0);
  const [pdfPosition, setPdfPosition] = useState<PdfPosition>({ page: 1, zoom: 1 }), [candidateBuild, setCandidateBuild] = useState<Build | null>(null), [viewCandidate, setViewCandidate] = useState(false);
  const [candidatePosition, setCandidatePosition] = useState<PdfPosition>({ page: 1, zoom: 1 });
  const [pdfJump, setPdfJump] = useState<PdfJump | null>(null), [pdfLocating, setPdfLocating] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false), [sourcePeek, setSourcePeek] = useState<SourcePeekValue | null>(null);
  const navigationHistory = useRef(new NavigationHistory<NavigationBookmark>()), [canGoBack, setCanGoBack] = useState(false);
  const sourceJumpRef = useRef<(from: number) => boolean>(() => false);
  sourceJumpRef.current = from => { if (docMode !== 'latex' || busy || gate.current.locked) return false; showInPdf({ from, to: from }); return true; };
  const [pdfNavigation, setPdfNavigation] = useState<{ reason: string; target?: PdfTarget } | null>(null);
  const [followRevision, setFollowRevision] = useState(0), followPending = useRef<{ projectId: string; id: string } | null>(null), followTasks = useRef(new LatestTask());
  const pdfRequest = useRef(0), displayedBuild = useRef<Build | null>(null); displayedBuild.current = preview?.build ?? (viewCandidate ? candidateBuild : build);
  const snapshotViewKey = JSON.stringify([pdfReview, pdfSession?.id, pdfReviewExports?.right, pdfReviewExports?.original, pdfReviewExports?.proposed]);
  const snapshotView = useRef(snapshotViewKey); snapshotView.current = snapshotViewKey;
  useEffect(() => { setSourcePeek(null); }, [snapshotViewKey]);
  const gate = useRef(new WorkGate(() => setLocked(gate.current.locked)));
  const focusAfterCommit = useRef<{ element: HTMLElement; projectId: string; waitForBuild?: boolean } | null>(null);
  useEffect(() => {
    const focusChanged = (event: FocusEvent) => {
      const pending = focusAfterCommit.current, target = event.target;
      if (pending && target instanceof Node && target !== document.body && !pending.element.contains(target)) focusAfterCommit.current = null;
    };
    document.addEventListener('focusin', focusChanged);
    return () => document.removeEventListener('focusin', focusChanged);
  }, []);
  useLayoutEffect(() => {
    const pending = focusAfterCommit.current;
    if (!pending || locked || gate.current.closing || (busy && pending.waitForBuild)) return;
    focusAfterCommit.current = null;
    // The commit barrier can drop focus to the body. CodeMirror also needs
    // its selection restored before the next keystroke.
    if (pending.projectId === project?.id && pending.element.isConnected &&
        document.activeElement === document.body && !pending.element.closest('[inert]')) {
      if (view.current?.contentDOM === pending.element) view.current.focus();
      else pending.element.focus({ preventScroll: true });
    }
  }, [busy, locked, project?.id]);
  const writer = useRef(new RecoveryWriter<BufferInput>(value => window.editor.persist(value), e => setError('Recovery could not be saved: ' + errorText(e))));
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null), projectRef = useRef<Project | null>(null), reviewRef = useRef<Review | null>(null), activeRef = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    if (project) void window.editor.referenceState(project.id).then(value => { if (live) setReferenceState(value); }).catch(e => { if (live) setError(errorText(e)); });
    return () => { live = false; };
  }, [project?.id]);
  async function changeFolderAccess(enabled: boolean) {
    if (!project || folderAccessOperation.current || aiBusy || chatBusy || busy || locked) return;
    const id = project.id;
    folderAccessOperation.current = true; setFolderAccessBusy(true);
    try { const value = await window.editor.setProjectFolderAccess(id, enabled); if (projectRef.current?.id === id) setReferenceState(value); }
    catch (e) { if (projectRef.current?.id === id) setError(errorText(e)); }
    finally { folderAccessOperation.current = false; setFolderAccessBusy(false); }
  }
  const [attachmentBusy, setAttachmentBusy] = useState(false), [attachmentPending, setAttachmentPending] = useState(false);
  const pdfToolbar = useRef<HTMLDivElement>(null);
  const ordinaryPdfFind = useRef<PdfPaneHandle>(null), changesPdfFind = useRef<PdfPaneHandle>(null), textDiffFind = useRef<TextDiffPaneHandle>(null);
  const commandRef = useRef<(command: string) => void>(() => {});
  const historyRef = useRef(false), laterRef = useRef(false);
  const [laterOnly, setLaterOnly] = useState(false);
  const [findOpen, setFindOpen] = useState(false), [query, setQuery] = useState(''), [findNotice, setFindNotice] = useState('');
  const [compareOpen, setCompareOpen] = useState(false), [baseline, setBaseline] = useState<Baseline | null>(null), [comparisonBusy, setComparisonBusy] = useState(false);
  const [comparisonVersions, setComparisonVersions] = useState<ComparisonVersion[]>([]);
  const comparisonRefresh = useRef(0);
  const [fastMode, setFastMode] = useState<boolean>(defaultReviewSettings.fastMode);
  const [followComments, setFollowComments] = useState(true), [changesOpen, setChangesOpen] = useState(true);
  const reviewScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (reviewScroll.current) reviewScroll.current.scrollTop = 0; lastReviewTop.current = 0; }, [activeId]);
  const [effort, setEffort] = useState<Effort>(defaultReviewSettings.effort), [effortBusy, setEffortBusy] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const [paperInstructions, setPaperInstructions] = useState(''), [savedInstructions, setSavedInstructions] = useState('');
  const guidanceDirty = paperInstructions !== savedInstructions || localEditsOnly !== savedPreferences.localEditsOnly || preserveVoice !== savedPreferences.preserveVoice;
  const [contextText, setContextText] = useState(''), [contextOpen, setContextOpen] = useState(false), [overviewOpen, setOverviewOpen] = useState(false);
  const contextDialog = useRef<HTMLElement>(null);
  useDialogFocus(contextDialog, () => setContextOpen(false), { open: contextOpen });
  const [savedSections, setSavedSections] = useState<SavedSectionReview | null>(null);
  useEffect(() => {
    let active = true;
    setSavedSections(null);
    if (reviewOpen && project) void window.editor.savedSectionReview(project.id)
      .then(saved => { if (active) setSavedSections(saved); }).catch(e => { if (active) setError(errorText(e)); });
    return () => { active = false; };
  }, [reviewOpen, project?.id]);
  const [sectionProgress, setSectionProgress] = useState<SectionProgress | null>(null), sectionRun = useRef<SectionReview | null>(null);
  const [toolbarCollapsed, setToolbarCollapsed] = useState(false), [paneSizes, setPaneSizes] = useState([.28, .33, .39]);
  const comparisonPosition = useRef<ComparisonPosition>({}), workspace = useRef<HTMLDivElement>(null);
  const [classic, setClassic] = useState(false), [classicSurface, setClassicSurface] = useState<'source' | 'pdf'>('source');
  const [layout, setLayout] = useState<WorkspaceState['layout']>('auto'), [compactTab, setCompactTab] = useState<WorkspaceState['compactTab']>('source'), [displayName, setDisplayName] = useState('');
  const [workspaceSize, setWorkspaceSize] = useState({ width: window.innerWidth, height: window.innerHeight - 90 });
  const arrangement = classic ? 'classic' : resolveLayout(layout, commentsHidden, pdfOpen, workspaceSize), showSource = !pdfReview && (classic ? classicSurface === 'source' : arrangement !== 'pdf-comments' && (arrangement !== 'tabs' || compactTab === 'source')), showPdf = !pdfReview && (classic ? classicSurface === 'pdf' : ['three','pdf-comments','writing','stacked'].includes(arrangement) && pdfOpen || arrangement === 'tabs' && compactTab === 'pdf');
  const lastSource = useRef<WorkspaceState['source'] | null>(null), lastReviewTop = useRef(0);
  useLayoutEffect(() => {
    const node = workspace.current; if (!node) return;
    const observer = new ResizeObserver(() => { if (node.clientWidth && node.clientHeight) setWorkspaceSize({ width: node.clientWidth, height: node.clientHeight }); });
    observer.observe(node); return () => observer.disconnect();
  }, [project?.id]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (showSource && editor) {
      const saved = restoredSource.current ?? lastSource.current;
      if (saved) { restoreSourcePosition(editor, saved); restoredSource.current = null; } else editor.requestMeasure();
    }
    if (!commentsHidden && reviewScroll.current) reviewScroll.current.scrollTop = lastReviewTop.current;
  }, [showSource, commentsHidden, project?.id]);
  const workspaceValues = useRef(defaultWorkspace()), restoredSource = useRef<WorkspaceState['source'] | null>(null);
  workspaceValues.current = { ...workspaceValues.current, autoAddComments, pdf: { page: pdfPosition.page, zoom: pdfPosition.zoom as WorkspaceState['pdf']['zoom'], scrollX: pdfPosition.scrollX ?? 0, scrollY: pdfPosition.scrollY ?? 0, flow: pdfPosition.flow, fit: pdfPosition.fit }, pdfBuildId: build?.id ?? project?.workspace?.pdfBuildId ?? null, pdfOpen, commentsHidden, paneSizes: paneSizes as WorkspaceState['paneSizes'], toolbarCollapsed, changesOpen, layout, classic, classicSurface, compactTab, displayName, followComments, reviewView: showHistory ? 'history' : laterOnly ? 'later' : 'pending' };
  const workspaceWriter = useRef(new RecoveryWriter<{ projectId: string; workspace: WorkspaceState }>(value => window.editor.setWorkspace(value.projectId, value.workspace), e => setNotice('Reading position could not be saved. Source recovery is separate. ' + errorText(e))));
  const workspaceCallback = useRef<() => void>(() => {}); workspaceCallback.current = scheduleWorkspace;

  const [waiting, setWaiting] = useState<WaitingResult[]>([]), [waitingNotices, setWaitingNotices] = useState<string[]>([]), [inboxBusy, setInboxBusy] = useState(false), [inboxOpen, setInboxOpen] = useState(false);
  const [waitingScope, setWaitingScope] = useState<string[] | null>(null);
  const [reviewOutcome, setReviewOutcome] = useState<{ projectId: string; requestIds: string[]; outcome: ReviewOutcome } | null>(null);
  const inbox = useRef<ResultInbox>();
  const canActOnComment = useRef<(c: Comment) => boolean>(() => false);
  canActOnComment.current = c => {
    if (busy || gate.current.locked || c.decision !== 'open') return false;
    if (c.replacement === null) return !discussionBusy && !effortBusy && !attachmentBusy && !attachmentPending && (!aiBusy || !!sectionRun.current?.canDiscuss);
    const current = input();
    if (!current) return false;
    try { proposalChanges(current.text, c); return true; } catch { return false; }
  };
  inbox.current ??= new ResultInbox({ api: window.editor, input, locked: () => gate.current.locked, autoAddComments: () => autoAddRef.current, begin: () => gate.current.begin('results'),
    install: (items, result) => {
      view.current?.dispatch({ effects: loadComments.of(items), annotations: Transaction.addToHistory.of(false) });
      const active = activeRef.current;
      const reassessed = result.kind === 'review' && result.reassessment && result.reassessment.commentId === active &&
        items.some(c => c.id === active && c.reassessedAt === result.createdAt);
      if (!active || reassessed) choose(visibleCommentId(items, reassessed ? result.comments[0]?.id ?? null : null, historyRef.current, laterRef.current), false);
    },
    canAct: c => canActOnComment.current(c), ready: (id, delivery) => window.editor.commentReady(id, delivery),
    flush, changed: (items, notices, working) => { setWaiting(items); setWaitingNotices(notices); setInboxBusy(working); },
    error: e => setError('A Codex result remains available in waiting results. ' + errorText(e)) });
  useEffect(() => { if (project && !locked) void inbox.current!.refresh(); }, [project?.id, locked, autoAddComments]);
  useEffect(() => { inbox.current!.checkReady(); }, [busy, locked, aiBusy, discussionBusy, effortBusy, attachmentBusy, attachmentPending, sectionProgress?.phase, comments]);
  useEffect(() => { setCandidatePosition({ page: 1, zoom: pdfPosition.zoom }); }, [candidateBuild?.id]);
  const pending = comments.filter(c => c.decision === 'open'), laterCount = pending.filter(c => c.later).length, visible = comments.filter(c => commentVisible(c, showHistory, laterOnly));
  const inspecting = inspection && comments.find(c => c.id === inspection.id && c.decision === 'applied');
  const active = pdfReview ? comments.find(c => c.id === activeId) : inspecting || visible.find(c => c.id === activeId), dirty = !!project && text !== savedText;
  const completeDocument = useMemo(() => documentMode(text) === 'latex', [text]);
  const previewCurrent = !!preview && preview.projectId === project?.id && preview.source === text && preview.engine === engine && !!active && active.id === preview.commentId && proposalSignature(active) === preview.candidate.signature;
  const previewPdfStatus = preview?.build && previewInspection?.buildId === preview.build.id ? previewInspection.status : 'checking';
  const previewPdfCurrent = previewCurrent && previewPdfStatus === 'valid';
  const previewPdfLabel = !previewCurrent || previewPdfStatus === 'changed' ? 'Preview out of date' : previewPdfStatus === 'unavailable' ? 'Preview inputs unavailable' : previewPdfStatus === 'checking' ? 'Checking preview inputs…' : 'Preview · not applied';
  useEffect(() => { view.current?.dispatch({ effects: language.current.reconfigure(docMode === 'latex' ? [StreamLanguage.define(stex), syntaxHighlighting(defaultHighlightStyle), bracketMatching(), latexReferences] : []) }); }, [docMode, project?.id]);

  useEffect(() => {
    setAttachmentPreview(null); setAttachmentPending(false); setAttachmentBusy(false); setAttachmentsOpen(false); setFeedbackOpen(false); setFeedbackContextId(undefined); setReferenceState({ roots: [], notices: [] }); setSourcesOpen(false);
    const id = project?.id;
    return () => { if (id) void window.editor.clearAttachments(id).catch(() => {}); };
  }, [project?.id]);
  function input(): BufferInput | null {
    const p = projectRef.current, editor = view.current, review = reviewRef.current;
    return p && review ? { projectId: p.id, text: editor ? editor.state.doc.toString() : p.text, review: { ...review, comments: editor ? editor.state.field(commentsField) : review.comments } } : null;
  }
  function validateTransaction(transaction: Transaction) {
    const current = input();
    if (!current) throw new Error('This paper is no longer open.');
    validateReviewTransaction(transaction, current);
  }
  function dispatchTransactions(transactions: readonly Transaction[], editor: EditorView) {
    // History and selection-history transactions can bypass transaction filters.
    // Validate the whole batch before publishing any state or consuming Undo.
    try {
      for (const transaction of transactions) if (transaction.docChanged || transaction.effects.some(e => e.is(loadComments) || e.is(patchComments) || e.is(alterComments))) validateTransaction(transaction);
    } catch (e) { setError(errorText(e)); return; }
    const accepted = transactions.filter(t => !t.isUserEvent('undo') && !t.isUserEvent('redo')).reduce((n, t) => n + t.state.field(commentsField).filter(c => c.decision === 'applied' && t.startState.field(commentsField).some(old => old.id === c.id && old.decision === 'open')).length, 0);
    for (const transaction of transactions) navigationHistory.current.map(transaction);
    editor.update(transactions);
    if (accepted) setChangeEvents(p => ({ ...p, accepted: p.accepted + accepted }));
  }
  async function flush() { const current = input(); if (current) await writer.current.flush(current); }
  function captureWorkspace() {
    const p = projectRef.current, editor = view.current;
    if (!p || !editor) return null;
    const position = restoredSource.current ?? (editor.dom?.getClientRects().length === 0 ? lastSource.current ?? workspaceValues.current.source : sourcePosition(editor));
    lastSource.current = position; workspaceValues.current.source = position;
    return { projectId: p.id, workspace: workspaceSchema.parse({ ...workspaceValues.current, source: position }) };
  }
  function scheduleWorkspace() {
    if (gate.current.locked) return;
    try { const value = captureWorkspace(); if (value) workspaceWriter.current.schedule(value); }
    catch (e) { setNotice('Reading position could not be recorded. ' + errorText(e)); }
  }
  async function flushWorkspace(strict = false) {
    try { const value = captureWorkspace(); if (value) await workspaceWriter.current.flush(value); else await workspaceWriter.current.flush(); }
    catch (e) { setNotice('Reading position could not be saved. Source recovery is separate. ' + errorText(e)); if (strict) throw e; }
  }
  function load(p: Project) {
    const mode = documentMode(p.text);
    setPasteRequest(0); setAttachmentsOpen(false); attachmentReturnReview.current = false;
    navigationHistory.current.clear(); setCanGoBack(false); setOutlineOpen(false); setSourcePeek(null);
    setChangeEvents({ accepted: 0, saved: 0 });
    focusAfterCommit.current = null;
    cancelPdfNavigation(); view.current?.destroy(); view.current = null;
    const saved = p.workspace ?? defaultWorkspace(); workspaceValues.current = saved; restoredSource.current = p.workspace?.source ?? null; lastSource.current = saved.source; lastReviewTop.current = 0;
    projectRef.current = p; reviewRef.current = p.review; activeRef.current = p.review.activeId;
    setReviewHistoryUnavailable(false);
    setPdfReview(false); setPdfSession(null); setPdfReviewBuilds([]); setPdfReviewExports(null); setFilesOpen(false); setChangesExport(null); setInspection(null); setActiveId(p.review.activeId); setProject(p); setEngine(p.engine); setEffort(p.effort); setFastMode(p.fastMode ?? defaultReviewSettings.fastMode);
    setReviewMode('continue'); setReviewHasConversation(false); setReviewNeedsReconnect(false); setReviewScope('document'); setReviewSelection(null); setReviewOptionsOpen(false); setReviewOutcome(null); setWaitingScope(null); setRejectionTarget(null); setGuidanceOpen(false); setSavedPreferences(p.editPreferences ?? defaultEditPreferences()); setLocalEditsOnly(p.editPreferences?.localEditsOnly ?? true); setPreserveVoice(p.editPreferences?.preserveVoice ?? true); setPaperInstructions(p.paperInstructions ?? ''); setSavedInstructions(p.paperInstructions ?? ''); setSectionProgress(null);
    setContextOpen(false); setContextText(''); setOverviewOpen(false); setInboxOpen(false); setBaseline(p.baseline); setCompareOpen(false); comparisonPosition.current = {};
    setComparisonVersions([]); comparisonRefresh.current++;
    setDocMode(mode); setRepresentation(mode === 'text' ? 'text' : 'pdf'); setSessionText(p.sessionBaseline?.text ?? p.text); setComparisonBase(p.baseline ? 'pinned' : 'session'); setPreview(null); previewCache.current = null;
    setText(p.text); setSavedText(p.recovered ? '\u0000recovered-unsaved' : p.text);
    setBuild(p.restoredPdf?.build ?? null); displayedBuild.current = p.restoredPdf?.build ?? null;
    setAnchorRepairStatus(''); setAnchorRepairReport(null); setChatStatus('Ready');
    setLastAttempt(null); setBuildRetry(null); approvedBuildInputs.current = undefined; buildHelpEpoch.current++; setDependencyStale(!!p.restoredPdf); setPdfText(p.restoredPdf?.text ?? '');
    autoAddRef.current = saved.autoAddComments ?? true; setAutoAddComments(autoAddRef.current); setClassic(saved.classic ?? false); setClassicSurface(saved.classicSurface ?? 'source'); setPdfPosition(saved.pdf); setPdfOpen(mode === 'text' || saved.pdfOpen); setCommentsHidden(saved.commentsHidden ?? false); setPaneSizes(saved.paneSizes); setToolbarCollapsed(saved.toolbarCollapsed); setFollowComments(saved.followComments); setChangesOpen(saved.changesOpen ?? true); setLayout(mode === 'text' && !saved.pdfOpen ? 'auto' : saved.layout ?? 'auto'); setCompactTab(saved.compactTab ?? 'source'); setDisplayName(saved.displayName ?? '');
    setNotesOpen(false); setWarningAcceptance(null); setCandidateBuild(null); setViewCandidate(false); setError(''); setNotice([...p.notices, documentModeNotice(p.text)].filter(Boolean).join(' '));
    historyRef.current = saved.reviewView === 'history'; setShowHistory(historyRef.current); laterRef.current = saved.reviewView === 'later'; setLaterOnly(laterRef.current);
    setFindOpen(false); setFindNotice(''); setStatus(p.recovered ? 'Unsaved work recovered' : 'Paper opened');
  }
  function openFind() { if (!view.current) return; revealSource(); setFindOpen(true); searchInput.current?.focus(); searchInput.current?.select(); }
  useEffect(() => { if (findOpen) { searchInput.current?.focus(); searchInput.current?.select(); } }, [findOpen]);
  function find(backwards = false) {
    const editor = view.current; if (!editor) return;
    const selection = editor.state.selection.main;
    const match = sourceMatch(editor.state.doc.toString(), query, selection.from, selection.to, backwards);
    setFindNotice(match ? `Line ${editor.state.doc.lineAt(match.from).number}` : query ? 'No match' : 'Enter text to find');
    if (match) editor.dispatch({ selection: { anchor: match.from, head: match.to }, effects: EditorView.scrollIntoView(match.from, { y: 'center' }) });
  }
  async function changeEngine(next: Engine) {
    const p = projectRef.current; if (!p) return;
    const done = gate.current.begin('engine'); if (!done) return;
    try { await window.editor.setEngine(p.id, next); if (projectRef.current?.id === p.id) { setEngine(next); setStatus('Engine saved for this paper'); } }
    catch (e) { setError(errorText(e)); } finally { done(); }
  }
  async function savePaperReviewSettings(next: PaperReviewSettings) {
    const p = projectRef.current; if (!p || aiBusy || busy || effortBusy) throw new Error('Finish the current work before changing paper settings.');
    const done = gate.current.begin('paper settings'); if (!done) throw new Error('Paper settings are busy.');
    try {
      await window.editor.setPaperReviewSettings(p.id, next);
      if (projectRef.current?.id !== p.id) return;
      const { engine, effort, fastMode, ...preferences } = next;
      Object.assign(p, { engine, effort, fastMode, editPreferences: preferences });
      setEngine(engine); setEffort(effort); setFastMode(fastMode); setSavedPreferences(preferences); setLocalEditsOnly(preferences.localEditsOnly); setPreserveVoice(preferences.preserveVoice);
    } finally { done(); }
  }
  async function changeFastMode(next: boolean) {
    const p = projectRef.current; if (!p || aiBusy || effortBusy) return;
    const done = gate.current.begin('fast mode'); if (!done) return;
    setEffortBusy(true);
    try { await window.editor.setFastMode(p.id, next); if (projectRef.current?.id === p.id) { p.fastMode = next; setFastMode(next); setStatus(next ? 'Fast mode enabled for this paper · increased usage' : 'Standard speed selected'); } }
    catch (e) { setError(errorText(e)); } finally { setEffortBusy(false); done(); }
  }
  async function changeEffort(next: Effort) {
    const p = projectRef.current; if (!p || aiBusy) return;
    const done = gate.current.begin('effort'); if (!done) return;
    setEffortBusy(true);
    try { await window.editor.setEffort(p.id, next); if (projectRef.current?.id === p.id) { setEffort(next); setStatus('Codex effort saved for this paper'); } }
    catch (e) { setError(errorText(e)); } finally { setEffortBusy(false); done(); }
  }
  async function refreshComparison(projectId = projectRef.current?.id) {
    if (!projectId) return;
    const sequence = ++comparisonRefresh.current;
    try {
      const state = await window.editor.comparisonVersions(projectId);
      if (projectRef.current?.id !== projectId || sequence !== comparisonRefresh.current || gate.current.closing) return;
      setComparisonVersions(state.versions); projectRef.current.baseline = state.baseline;
      setBaseline(state.baseline); setComparisonBase(state.baseline ? 'pinned' : 'session');
    } catch (e) { if (projectRef.current?.id === projectId) setNotice(errorText(e)); }
  }
  async function selectComparison(action: (projectId: string) => Promise<Baseline | null>) {
    const p = projectRef.current; if (!p) return false;
    const done = gate.current.begin('comparison'); if (!done) return false;
    comparisonRefresh.current++;
    setComparisonBusy(true);
    try {
      const kept = await action(p.id);
      if (!kept || projectRef.current?.id !== p.id || gate.current.closing) return false;
      p.baseline = kept; setBaseline(kept); setComparisonBase('pinned'); setError(''); setStatus(`Comparing with ${kept.name}`);
      await refreshComparison(p.id); return true;
    } catch (e) { setError(errorText(e)); return false; } finally { setComparisonBusy(false); done(); }
  }
  async function keepComparison(name?: string) {
    const captured = input(); if (!captured) return false;
    return selectComparison(id => name === undefined ? window.editor.chooseBaseline(id) : window.editor.pinBaseline({ projectId: id, text: captured.text, name }));
  }
  async function compareSavedVersion(versionId: string) {
    if (!await selectComparison(id => window.editor.compareSavedVersion(id, versionId))) throw new Error('The comparison version was not changed.');
  }
  function returnToSource(position?: number) {
    revealSource();
    setCompareOpen(false);
    const editor = view.current, previouslyFocused = document.activeElement;
    requestAnimationFrame(() => {
      if (!editor || view.current !== editor) return;
      editor.requestMeasure();
      if (position !== undefined) { const at = Math.min(position, editor.state.doc.length); editor.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) }); }
      // Do not take focus back if the author already moved to a PDF/control field.
      if (document.activeElement === document.body || document.activeElement === previouslyFocused || editor.dom.contains(document.activeElement)) editor.focus();
    });
  }
  function confirmPassage() {
    const editor = view.current; if (!editor || !active) return;
    try { const selected = editor.state.selection.main; const { from, to, before, after, validity } = reattachComment(editor.state.doc.toString(), active, selected.from, selected.to); patch(active.id, { from, to, before, after, validity }, true); setStatus('Comment attached to the selected passage'); setError(''); }
    catch (e) { setError(errorText(e)); }
  }
  async function repairAnchors() {
    const captured = input(), editor = view.current;
    if (!captured || !editor || busy || anchorRepairBusy || gate.current.locked) return;
    const request = { projectId: captured.projectId, text: captured.text, comments: captured.review.comments.filter(needsAnchorRepair) };
    if (!request.comments.length) return;
    const done = gate.current.begin('anchors'); if (!done) return;
    const epoch = anchorCancelEpoch.current, began = performance.now();
    const cancelled = () => gate.current.closing || epoch !== anchorCancelEpoch.current || projectRef.current?.id !== request.projectId || view.current !== editor;
    let outcome: 'complete' | 'cancelled' | 'error' = 'error';
    setAnchorRepairBusy(true); setError(''); setAnchorRepairReport(null);
    setAnchorRepairStatus('Repairing anchors · Sol High · Fast');
    try {
      await flush(); if (cancelled()) return;
      setContextText(prepareAnchorRepair(request.text, request.comments).prompt);
      const result = await window.editor.repairAnchors(request);
      if (cancelled()) return;
      const patches = anchorRepairPatches(request, editor.state.doc.toString(), editor.state.field(commentsField), result);
      if (patches.length) {
        if (gate.current.locked) throw new Error('The editor is finishing another operation. Run Repair anchors again.');
        const transaction = editor.state.update({ effects: patchComments.of(patches), annotations: isolateHistory.of('full') });
        validateTransaction(transaction); editor.dispatch(transaction);
        await flush();
      }
      if (cancelled()) return;
      const remaining = editor.state.field(commentsField).filter(needsAnchorRepair).length;
      setAnchorRepairReport({ projectId: request.projectId, text: request.text, unresolved: result.unresolved });
      setAnchorRepairStatus(`${patches.length} ${patches.length === 1 ? 'anchor' : 'anchors'} repaired${remaining ? ` · ${remaining} still need checking` : ''}${patches.length ? ' · Undo available' : ''}`);
      outcome = 'complete';
    } catch (e) { if (!cancelled()) { setError(errorText(e)); setAnchorRepairStatus('Anchor repair stopped'); } }
    finally {
      if (cancelled()) { outcome = 'cancelled'; if (!gate.current.closing) setAnchorRepairStatus('Anchor repair cancelled'); }
      traceInteraction('anchor-repair', { projectId: request.projectId, outcome, elapsedMs: performance.now() - began });
      setAnchorRepairBusy(false); done();
    }
  }
  function linkQuestion() {
    const editor = view.current, c = editor?.state.field(commentsField).find(c => c.id === activeRef.current);
    if (!editor || !c || busy || gate.current.locked) return;
    try {
      const selection = editor.state.selection.main;
      const linked = linkQuestionToSelection(editor.state.doc.toString(), c, selection.from, selection.to);
      if (patch(c.id, { original: linked.original, questionOriginal: linked.questionOriginal, messages: linked.messages, alternatives: linked.alternatives, from: linked.from, to: linked.to, before: linked.before, after: linked.after, validity: linked.validity }, true)) { setError(''); setStatus('Question linked to the selected passage · Undo restores its earlier link'); }
    } catch (e) { setError(errorText(e)); }
  }
  function rejectRemaining() {
    const editor = view.current; if (!editor || busy || gate.current.locked) return;
    const count = editor.state.field(commentsField).filter(c => c.decision === 'open' && !c.later).length;
    if (!count) return;
    try {
      const transaction = editor.state.update(dismissPendingComments(editor.state)); validateTransaction(transaction); editor.dispatch(transaction);
      historyRef.current = false; laterRef.current = false; setShowHistory(false); setLaterOnly(false); choose(null, false);
      setStatus(`${count} comments rejected · Kept in History; Undo restores them`); setError('');
    } catch (e) { setError(errorText(e)); }
  }
  function choose(id: string | null, reveal = true, follow = false, remember = true) {
    if (gate.current.locked) return;
    if (id && id !== activeRef.current) traceInteraction('comment-select', { projectId: projectRef.current?.id, commentId: id });
    if (inspection) setStatus('Ready');
    setInspection(null);
    if (id !== activeRef.current) { leavePreview(); setNotesOpen(false); }
    cancelPdfNavigation();
    const items = view.current?.state.field(commentsField) ?? [];
    if (id !== null) id = visibleCommentId(items, id, historyRef.current, laterRef.current);
    if (remember && reviewRef.current) reviewRef.current = { ...reviewRef.current, activeId: id };
    activeRef.current = id; setActiveId(id); const editor = view.current;
    if (!editor) return;
    const c = editor.state.field(commentsField).find(c => c.id === id);
    editor.dispatch({ effects: [selectComment.of(id), ...(c && reveal && c.to > c.from && c.validity !== 'missing' && c.validity !== 'ambiguous' ? [EditorView.scrollIntoView(c.from, { y: 'center' })] : [])] });
    if (follow && id && projectRef.current) { followPending.current = { projectId: projectRef.current.id, id }; setFollowRevision(value => value + 1); }
  }
  function move(delta: number) {
    traceInteraction('comment-navigation', { projectId: projectRef.current?.id, commentId: activeRef.current ?? undefined, mode: delta > 0 ? 'next' : 'previous' });
    const editor = view.current; if (!editor) return;
    if (inspection && delta > 0) { const next = inspection.next; setInspection(null); choose(next, true, true); return; }
    choose(nextCommentId(editor.state.field(commentsField), activeRef.current, delta, historyRef.current, laterRef.current), true, true);
  }
  function inspectComment(id: string) {
    if (gate.current.locked) return;
    const c = view.current?.state.field(commentsField).find(item => item.id === id);
    if (!c) { setNotice('This comment is no longer in Comments or History.'); return; }
    historyRef.current = c.decision !== 'open'; setShowHistory(historyRef.current);
    laterRef.current = c.decision === 'open' && c.later; setLaterOnly(laterRef.current);
    setFeedbackOpen(false); setPdfReview(false); revealComments(true); choose(c.id, true, true);
  }
  function showWaitingResults(ids: string[] | null = null) {
    setWaitingScope(ids); setReviewOpen(false); setInboxOpen(true); void inbox.current!.refresh();
  }
  function showReviewHistory(value: boolean) {
    historyRef.current = value; setShowHistory(value); laterRef.current = false; setLaterOnly(false);
    choose(visibleCommentId(view.current?.state.field(commentsField) ?? [], activeRef.current, value), true, true);
  }
  function showLater() {
    const value = !laterRef.current;
    laterRef.current = value; setLaterOnly(value); historyRef.current = false; setShowHistory(false);
    choose(visibleCommentId(view.current?.state.field(commentsField) ?? [], activeRef.current, false, value), true, true);
  }
  function markLater() {
    traceInteraction('later', { projectId: projectRef.current?.id, commentId: activeRef.current ?? undefined });
    const c = view.current?.state.field(commentsField).find(c => c.id === activeRef.current);
    if (c?.decision === 'open' && patch(c.id, { later: !c.later }, true)) { move(1); setStatus(c.later ? 'Returned comment to pending' : 'Comment kept for later'); }
  }
  function patch(id: string, fields: Partial<Comment>, inHistory = false) {
    const editor = view.current; if (!editor || gate.current.locked) return false;
    try {
      const tr = editor.state.update({ effects: patchComments.of([{ id, fields }]), annotations: inHistory ? isolateHistory.of('full') : Transaction.addToHistory.of(false) });
      validateTransaction(tr); // Validate source + review before touching the view.
      editor.dispatch(tr); return true;
    } catch (e) { setError(errorText(e)); return false; }
  }
  function appendReview(incoming: Comment[], recordHistory = false, keepPlace = false) {
    if (!keepPlace) setCommentsHidden(false);
    const editor = view.current; if (!editor || gate.current.locked) return;
    const existing = editor.state.field(commentsField), merged = mergeComments(existing, incoming);
    const transaction = editor.state.update({ effects: recordHistory ? alterComments.of({ add: merged.slice(existing.length), remove: [] }) : loadComments.of(merged), annotations: recordHistory ? isolateHistory.of('full') : Transaction.addToHistory.of(false) });
    validateTransaction(transaction);
    editor.dispatch(transaction);
    if (keepPlace && activeRef.current) return;
    historyRef.current = false; setShowHistory(false); laterRef.current = false; setLaterOnly(false); choose(merged[existing.length]?.id ?? activeRef.current);
  }
  function addAuthorComment() {
    const editor = view.current; if (!editor || gate.current.locked) return;
    const { from, to, empty } = editor.state.selection.main;
    if (empty) { setError('Select a passage in the source first, then add your comment.'); return; }
    try {
      const source = editor.state.doc.toString();
      const comment = captureContext(source, commentSchema.parse({ id: crypto.randomUUID(), category: 'Your comment', title: 'Your note or question', explanation: 'Add a note or ask Codex about this passage.', original: source.slice(from, to), replacement: null, from, to, validity: 'current' }));
      appendReview([comment]); setNotesOpen(true); setError(''); setStatus('Comment added to the selected passage');
    } catch (e) { setError(errorText(e)); }
  }
  function returnToPending(c: Comment) {
    const editor = view.current;
    if (!editor || (c.decision !== 'dismissed' && c.decision !== 'resolved')) return;
    const restored = locate(editor.state.doc.toString(), { ...c, decision: 'open', later: false }, true);
    if (!patch(c.id, restored, true)) return;
    historyRef.current = false; laterRef.current = false; setShowHistory(false); setLaterOnly(false);
    choose(c.id); setStatus('Returned to pending');
  }
  function finishComment(decision: 'dismissed' | 'resolved') {
    const c = view.current?.state.field(commentsField).find(c => c.id === activeRef.current);
    if (c?.decision === 'open' && patch(c.id, { decision }, true)) { traceInteraction(decision === 'dismissed' ? 'reject' : 'resolve', { projectId: projectRef.current?.id, commentId: c.id }); move(1); }
  }
  function saveRejectionReason(id: string, reason: string) {
    const c = view.current?.state.field(commentsField).find(c => c.id === id);
    if (!c || !['open', 'dismissed'].includes(c.decision) || busy || gate.current.locked) return;
    if (patch(c.id, { rejectionReason: reason.trim() || undefined, decision: 'dismissed' }, true)) {
      setRejectionTarget(null);
      if (c.decision === 'open' && activeRef.current === c.id && !pdfReview) move(1);
      setStatus('Rejected with reason · kept in History · Undo available');
    }
  }
  function startPdfReview(restart = false) {
    const current = input();
    if (!current || busy || aiBusy || !completeDocument) return;
    captureWorkspace(); cancelPdfNavigation(); leavePreview(); setCompareOpen(false); setClassic(false);
    if (!pdfSession || restart) setPdfSession({ id: crypto.randomUUID(), original: current.text, comments: structuredClone(current.review.comments.filter(c => c.decision === 'open' && !c.later)) });
    setNotesOpen(false); setPdfReview(true);
  }
  function selectPdfReviewComment(id: string) {
    if (gate.current.locked) return;
    if (activeRef.current !== id) setNotesOpen(false);
    if (reviewRef.current) reviewRef.current = { ...reviewRef.current, activeId: id };
    activeRef.current = id; setActiveId(id); setInspection(null);
    view.current?.dispatch({ effects: selectComment.of(id) });
  }
  async function decidePdfReview(ids: string[], decision: 'applied' | 'dismissed' | 'resolved', mode: 'individual' | 'bulk') {
    const editor = view.current, captured = input(), session = pdfSession;
    if (!editor || !captured || !session || busy || gate.current.locked || !ids.length) return false;
    const allowed = new Set(session.comments.map(c => c.id));
    const chosen = editor.state.field(commentsField).filter(c => ids.includes(c.id));
    if (new Set(ids).size !== ids.length || chosen.length !== ids.length || chosen.some(c => !allowed.has(c.id) || c.decision !== 'open')) return false;
    try {
      if (decision === 'applied') {
        const plan = pdfReviewPlan(session, captured.text, captured.review.comments);
        if (mode === 'bulk' && ids.some(id => !plan.applicable.includes(id))) throw new Error('A selected suggestion is no longer applicable. Inspect its current wording.');
        if (mode === 'bulk') {
          await compile(undefined, undefined, { acceptIds: ids });
          return ids.every(id => view.current?.state.field(commentsField).find(c => c.id === id)?.decision === 'applied');
        }
        await acceptWithoutCompile(ids[0]);
        return view.current?.state.field(commentsField).find(c => c.id === ids[0])?.decision === 'applied';
      }
      const transaction = editor.state.update({ effects: patchComments.of(chosen.map(c => ({ id: c.id, fields: { decision } }))), annotations: isolateHistory.of('full') });
      validateTransaction(transaction); editor.dispatch(transaction);
      await flush(); setStatus(decision === 'dismissed' ? 'Rejected · kept in History · Undo available' : 'Comment resolved');
      return true;
    } catch (e) { setError(errorText(e)); return false; }
  }
  useEffect(() => {
    if (!project || !host.current) return;
    const state = initialState(project.text, project.review.comments, () => setError('This edit would exceed the source size limit. The existing source was kept.'));
    const editor = new EditorView({ parent: host.current, dispatchTransactions, state: state.update({ effects: StateEffect.appendConfig.of([
      activeField, highlights, lineNumbers(), EditorView.lineWrapping, drawSelection(), language.current.of(documentMode(project.text) === 'latex' ? [StreamLanguage.define(stex), syntaxHighlighting(defaultHighlightStyle), bracketMatching(), latexReferences] : []),
      EditorState.transactionFilter.of(tr => gate.current.locked && (tr.docChanged || tr.effects.some(e => e.is(loadComments) || e.is(patchComments) || e.is(alterComments))) ? [] : tr),
      keymap.of([{ key: 'Mod-f', run: () => { openFind(); return true; } }, { key: 'Mod-z', run: () => { doHistory(); return true; }, shift: () => { doHistory(true); return true; } }, { key: 'Mod-y', run: () => { doHistory(true); return true; } }, ...defaultKeymap,
        ...historyKeymap.map(binding => ({ ...binding, run: (editor: EditorView) => { if (!gate.current.locked) binding.run?.(editor); return true; } }))
      ]), EditorView.contentAttributes.of({ 'aria-label': 'Document source', spellcheck: 'false' }),
      EditorView.updateListener.of(update => {
        for (const transaction of update.transactions) {
          if (transaction.docChanged && transaction.isUserEvent('input.paste') &&
              !transaction.startState.doc.toString().trim() && transaction.newDoc.toString().trim()) {
            void window.editor.captureInitialPaste({ projectId: project.id, text: transaction.newDoc.toString() })
              .then(() => refreshComparison(project.id))
              .catch(e => { if (projectRef.current?.id === project.id) setNotice('The original paste could not be kept for comparison. ' + errorText(e)); });
          }
        }
        if (update.docChanged || update.selectionSet) {
          const selection = update.state.selection.main;
          setReviewSelection(old => selection.empty ? null : old?.from === selection.from && old.to === selection.to ? old : { from: selection.from, to: selection.to });
          if (update.docChanged || update.transactions.some(tr => tr.selection && !tr.annotation(restoringWorkspace))) cancelPdfNavigation();
          workspaceCallback.current();
        }
        if (update.docChanged || update.transactions.some(tr => tr.effects.length)) {
          setText(update.state.doc.toString()); setComments(update.state.field(commentsField)); setCanUndo(undoDepth(update.state) > 0);
        }
      }),
      EditorView.domEventHandlers({ mousedown(event, v) {
        if (event.button !== 0 || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return false;
        const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
        if (pos === null || !sourceJumpRef.current(pos)) return false;
        event.preventDefault(); return true;
      }, scroll() { workspaceCallback.current(); return false; }, click(event, v) {
        const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
        const c = pos === null ? undefined : v.state.field(commentsField).find(c => c.decision === 'open' && c.to > c.from && c.from <= pos && c.to >= pos && !['missing', 'ambiguous'].includes(c.validity));
        if (c) choose(c.id, false);
        return false;
      } })
    ]) }).state });
    view.current = editor; setComments(editor.state.field(commentsField)); setCanUndo(false);
    // Showing the first available comment must not dirty an otherwise untouched review.
    choose(project.review.activeId ?? project.review.comments.find(c => c.decision === 'open')?.id ?? null, !project.workspace, false, false);
    const position = restoredSource.current;
    if (position && editor.dom.getClientRects().length) { restoredSource.current = null; restoreSourcePosition(editor, position); }
    return () => { if (view.current === editor) { editor.destroy(); view.current = null; } };
  }, [project?.id]);
  useEffect(() => { if (project) void refreshComparison(project.id); }, [project?.id]);
  useEffect(() => {
    const done = gate.current.begin('project'); if (!done) return;
    void window.editor.resumeProject().then(async opened => {
      if (opened && 'kind' in opened && gate.current.closing) { await window.editor.cancelTextImport(opened.id); return; }
      const p = opened && 'kind' in opened ? await textImport.current!.request(opened) : opened;
      if (p) load(p);
    }).catch(e => setError(errorText(e))).finally(done);
  }, []);
  useEffect(() => {
    const current = input(); if (current && !gate.current.locked) writer.current.schedule(current);
  }, [project?.id, text, comments, activeId]);
  useEffect(() => { scheduleWorkspace(); }, [project?.id, pdfPosition, pdfOpen, commentsHidden, paneSizes, toolbarCollapsed, changesOpen, layout, classic, classicSurface, compactTab, displayName, followComments, laterOnly, showHistory, autoAddComments, build?.id]);
  useEffect(() => () => { writer.current.clearTimers(); workspaceWriter.current.clearTimers(); }, []);
  async function close(toHome = false, confirmed = false, saveFile = false) {
    if (toHome && !projectRef.current) return;
    if (cleanupActive.current || gate.current.closing) {
      if (!toHome) {
        const message = 'Finish the current close or cleanup operation, then close this window.';
        setError(message); await window.editor.closeFailed(message);
      }
      return;
    }
    if (toHome && !confirmed) { setCloseProjectOpen(true); return; }
    if (previewJob.current) previewJob.current.cancelled = true;
    if (preambleRun.current) preambleRun.current.cancelled = true;
    if (buildRun.current) buildRun.current.cancelled = true;
    try { await gate.current.close(() => Promise.all([textImport.current!.cancel(), window.editor.cancelBuild(), window.editor.cancelChat(), window.editor.cancelAnchorRepair(), sectionRun.current ? sectionRun.current.stop() : window.editor.cancelCodex()]), async () => {
      if (saveFile) {
        const finalDraft = input();
        if (!finalDraft) throw new Error('The draft is unavailable for saving.');
        await saveSource(finalDraft);
      } else await flush();
      await flushWorkspace();
    }, async () => {
      if (toHome) {
        await window.editor.closeProject(projectRef.current!.id);
        // A fresh renderer clears all paper panels, chat context and late UI
        // callbacks. The main process now resumes to Home, including on restart.
        window.location.reload();
      } else await window.editor.finishClose();
    }); }
    catch (e) { setError((toHome ? 'The project stayed open because closing could not finish: ' : 'The window stayed open because closing could not finish: ') + errorText(e) + ' Retry Save or export your source.'); if (!toHome) await window.editor.closeFailed(errorText(e)); if (confirmed) throw e; }
  }
  async function prepareProjectCleanup(): Promise<CleanupPreview> {
    const id = projectRef.current!.id;
    if (cleanupActive.current) return window.editor.previewProjectCleanup(id);
    await window.editor.reserveCleanup();
    if (previewJob.current) previewJob.current.cancelled = true;
    if (preambleRun.current) preambleRun.current.cancelled = true;
    if (buildRun.current) buildRun.current.cancelled = true;
    let prepared: CleanupPreview | undefined;
    try {
      await gate.current.close(() => Promise.all([window.editor.cancelBuild(), window.editor.cancelChat(), window.editor.cancelAnchorRepair(), sectionRun.current ? sectionRun.current.stop() : window.editor.cancelCodex()]), async () => { await flush(); await flushWorkspace(true); }, async () => {
        prepared = await window.editor.previewProjectCleanup(id); cleanupActive.current = true;
      });
      if (!prepared) throw new Error('Another close operation is already in progress.');
      return prepared;
    } catch (e) { await window.editor.cancelProjectCleanup(); gate.current.cancelClose(); throw e; }
  }
  async function listDataCleanup(mode: CleanupMode, days: number): Promise<CleanupPapers> {
    if (cleanupActive.current) return window.editor.listCleanupPapers({ mode, days });
    await window.editor.reserveCleanup();
    let result: CleanupPapers | undefined;
    try {
      await gate.current.close(() => Promise.all([window.editor.cancelBuild(), window.editor.cancelChat(), window.editor.cancelAnchorRepair(), sectionRun.current ? sectionRun.current.stop() : window.editor.cancelCodex()]), async () => { await flush(); await flushWorkspace(true); }, async () => {
        cleanupActive.current = true; result = await window.editor.listCleanupPapers({ mode, days });
      });
      if (!result) throw new Error('Another close operation is already in progress.');
      return result;
    } catch (e) { cleanupActive.current = false; await window.editor.cancelProjectCleanup(); gate.current.cancelClose(); throw e; }
  }
  async function cancelProjectCleanup() {
    if (cleanupActive.current) { await window.editor.cancelProjectCleanup(); cleanupActive.current = false; gate.current.cancelClose(); }
    setCloseProjectOpen(false);
  }
  useEffect(() => window.editor.onCloseRequested(() => { void close(); }), []);
  useEffect(() => window.editor.onCommand(command => commandRef.current(command)), []);
  useEffect(() => window.editor.onCodexProgress(message => setStatus(message)), []);
  useEffect(() => window.editor.onChatProgress(message => setChatStatus(message)), []);
  useEffect(() => window.editor.onAnchorProgress(message => setAnchorRepairStatus(message)), []);
  useEffect(() => window.editor.onReviewResult(id => { if (projectRef.current?.id === id) void inbox.current!.refresh(); }), []);
  useEffect(() => {
    let disposed = false;
    setInputInspection(null);
    const check = () => { if (build && project) void window.editor.inspectBuild({ projectId: project.id, buildId: build.id, text: pdfText }).then(result => { if (!disposed && result.status !== 'deferred') { setInputInspection(result.status); setDependencyStale(result.status !== 'valid'); } }).catch(() => { if (!disposed) { setInputInspection('unavailable'); setDependencyStale(true); } }); };
    window.addEventListener('focus', check); return () => { disposed = true; window.removeEventListener('focus', check); };
  }, [build, project?.id, pdfText]);

  useEffect(() => {
    const captured = preview;
    if (!captured?.build || captured.state !== 'ready' || !project || captured.projectId !== project.id || !showPdf || compareOpen || representation !== 'pdf') return;
    const buildId = captured.build.id;
    let disposed = false, revision = 0, retry: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const request = ++revision;
      clearTimeout(retry);
      setPreviewInspection({ buildId, status: 'checking' });
      if (busy) return; // The effect retries after the foreground build settles.
      try {
        const result = await window.editor.inspectBuild({ projectId: captured.projectId, buildId, text: captured.candidate.text });
        if (disposed || request !== revision) return;
        if (result.status === 'deferred') { retry = setTimeout(() => void check(), 500); return; }
        setPreviewInspection({ buildId, status: result.status });
      } catch { if (!disposed && request === revision) setPreviewInspection({ buildId, status: 'unavailable' }); }
    };
    const focused = () => void check();
    void check(); window.addEventListener('focus', focused);
    return () => { disposed = true; clearTimeout(retry); window.removeEventListener('focus', focused); };
  }, [project?.id, preview?.build?.id, preview?.candidate.text, preview?.state, showPdf, compareOpen, representation, busy]);

  async function open(demo = false, reload = false, draft = false, recentId?: string, locate = false) {
    const done = gate.current.begin('project'); if (!done) return;
    try {
      // Locating uses a native picker and keeps a stale paper's live draft in its own window.
      if (!locate) { await flush(); await flushWorkspace(); }
      if (gate.current.closing) return;
      const opened = recentId ? await window.editor.openRecentProject(recentId) : reload && projectRef.current ? await window.editor.reload(projectRef.current.id) : draft ? await window.editor.openDraft() : demo ? await window.editor.openDemo() : await window.editor.openProject(locate);
      if (opened && 'kind' in opened && gate.current.closing) { await window.editor.cancelTextImport(opened.id); return; }
      const p = opened && 'kind' in opened ? await textImport.current!.request(opened) : opened;
      if (p) { load(p); if (demo) setStatus('Sample · prepared feedback'); if (draft) setStatus('New draft'); }
    } catch (e) { setError(errorText(e)); } finally { done(); }
  }
  async function saveSource(captured: BufferInput) {
    await writer.current.flush(captured);
    const saved = await window.editor.save(captured);
    if (projectRef.current?.id !== captured.projectId) return;
    if (saved?.baseline) { projectRef.current.baseline = saved.baseline; setBaseline(saved.baseline); setComparisonBase('pinned'); }
    if (saved?.historyNotice) setNotice(saved.historyNotice);
    setSavedText(captured.text); setChangeEvents(p => ({ ...p, saved: p.saved + 1 })); setStatus('Saved'); setError('');
  }
  async function save() {
    const captured = input(); if (!captured) return;
    const done = gate.current.begin('save'); if (!done) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) {
      focusAfterCommit.current = { element: focused, projectId: captured.projectId };
    }
    try { await gate.current.commit(() => saveSource(captured)); }
    catch (e) { setError(errorText(e)); } finally { done(); }
  }
  async function exportSource(recovered = false, format?: 'tex' | 'txt') {
    const choice = recovered ? recovery?.choices[recoveryChoice] : undefined;
    const source = choice ? { name: recovery!.name, text: choice.text } : !recovered && projectRef.current && view.current ? { name: projectRef.current.name, text: view.current.state.doc.toString() } : null;
    if (!source) return;
    const done = gate.current.begin('export'); if (!done) return;
    try { const file = await window.editor.exportSource({ ...source, format }); if (file) { setNotice(`Exported a source copy to ${file}`); setStatus('Source copy exported'); } }
    catch (e) { setError(errorText(e)); } finally { done(); }
  }
  async function inspectRecovery() {
    const done = gate.current.begin('inspect'); if (!done) return;
    try { const found = await window.editor.inspectRecovery(); if (found && !gate.current.closing) { setRecovery(found); setRecoveryChoice(0); } }
    catch (e) { setError(errorText(e)); } finally { done(); }
  }
  async function restoreVerifiedReview() {
    const offer = recovery?.reviewOffer;
    if (!offer || projectRef.current) return;
    const done = gate.current.begin('inspect'); if (!done) return;
    try {
      const archive = await window.editor.restoreVerifiedReview(offer.id);
      setRecovery(null); setError(''); setStatus('Review restored');
      setNotice('Restored the verified review. Open the original paper to continue. The damaged review is preserved at ' + archive);
    } catch (e) { setError(errorText(e)); }
    finally { done(); }
  }
  function showHelp(query = '') { setHelpQuery(query); setHelpOpen(true); }
  async function importReview() {
    const captured = input(); if (!captured) return;
    const done = gate.current.begin('import'); if (!done) return;
    try { const imported = await window.editor.importReview(captured.projectId, captured.text); if (imported && !gate.current.locked && projectRef.current?.id === captured.projectId && view.current?.state.doc.toString() === captured.text) {
      appendReview(imported.comments); setReviewOpen(false); setStatus(`Imported ${imported.comments.length} comments`);
    } } catch (e) { setError(errorText(e) + ' The imported file is unchanged.'); } finally { done(); }
  }
  async function comparisonWork<T>(kind: 'build' | 'arrange', action: () => Promise<T>): Promise<T> {
    const projectId = projectRef.current?.id, epoch = codexCancelEpoch.current, buildEpoch = buildHelpEpoch.current;
    const cancelled = () => gate.current.closing || projectRef.current?.id !== projectId || epoch !== codexCancelEpoch.current || buildEpoch !== buildHelpEpoch.current;
    // A save or acceptance can finish between agent phases. Use the actual
    // operation barrier, not a React render's older busy flags.
    await gate.current.idle();
    if (cancelled()) throw new Error('Comparison cancelled.');
    const done = gate.current.begin(kind === 'build' ? 'build' : 'ai');
    if (!done) throw new Error('Another operation is active.');
    if (kind !== 'build') setCodexTask('PDF comparison');
    (kind === 'build' ? setBusy : setAiBusy)(true);
    try {
      await flush();
      if (cancelled()) throw new Error('Comparison cancelled.');
      const value = await action();
      if (cancelled()) throw new Error('Comparison cancelled.');
      return value;
    } finally { (kind === 'build' ? setBusy : setAiBusy)(false); done(); }
  }
  async function cancelCompilation() {
    buildHelpEpoch.current++;
    if (previewJob.current) previewJob.current.cancelled = true;
    if (buildRun.current) buildRun.current.cancelled = true;
    try { await window.editor.cancelBuild(); } catch (e) { setError(errorText(e)); }
  }
  function leavePreview() {
    if (previewJob.current && !previewJob.current.cancelled) {
      previewJob.current.cancelled = true;
      void window.editor.cancelBuild().catch(e => setError(errorText(e)));
    }
    setPreview(null);
  }
  function switchToPdf() {
    if (!completeDocument) return;
    setDocMode('latex'); setRepresentation('pdf'); setPdfOpen(true); setCompareOpen(false);
  }
  async function previewSuggestion() {
    traceInteraction('proposal-preview', { projectId: projectRef.current?.id, commentId: activeRef.current ?? undefined });
    const captured = input(), editor = view.current;
    const c = captured?.review.comments.find(item => item.id === activeRef.current);
    if (!captured || !editor || !c || busy || gate.current.locked) return;
    let candidate: PreparedPreview;
    try { candidate = proposalPreview(captured.text, c); }
    catch (e) { setNotice('Preview not possible. ' + errorText(e)); return; }
    const draft: PreviewState = { requestedAt: Date.now(), projectId: captured.projectId, commentId: c.id, source: captured.text, candidate, engine, state: 'ready' };
    cancelPdfNavigation(); setCompareOpen(false); setViewCandidate(false); setPdfOpen(true); revealPdf();
    setPreviewPosition({ page: 1, zoom: pdfPosition.zoom });
    if (representation === 'changes' && docMode === 'latex') { setPreview(draft); return; }
    if (docMode === 'text' || representation === 'text') { setRepresentation('text'); setPreview(draft); return; }
    const problem = pdfPreviewProblem(captured.text, c, candidate);
    if (problem) { setPreview({ ...draft, state: 'unavailable', reason: problem }); return; }
    const done = gate.current.begin('build'); if (!done) return;
    const job = { cancelled: false }; previewJob.current = job;
    const alive = () => !job.cancelled && !gate.current.closing && projectRef.current?.id === captured.projectId;
    const unchanged = () => alive() && view.current === editor && editor.state.doc.toString() === captured.text && activeRef.current === c.id && editor.state.field(commentsField).some(item => item.id === c.id && proposalSignature(item) === candidate.signature);
    setBusy(true); setPreview({ ...draft, state: 'building' });
    try {
      const cached = previewCache.current;
      const reusable = cached?.build && cached.projectId === captured.projectId && cached.source === captured.text && cached.engine === engine && cached.candidate.signature === candidate.signature && await window.editor.validateBuild({ projectId: captured.projectId, buildId: cached.build.id, text: candidate.text });
      if (!alive()) return;
      const result = reusable ? cached!.build! : await window.editor.compile({ projectId: captured.projectId, text: candidate.text, engine, purpose: 'proposal', selectedPaths: approvedBuildInputs.current });
      if (!alive()) return;
      if (!unchanged()) { setPreview({ ...draft, state: 'unavailable', reason: 'The draft or proposal changed. Refresh the preview.' }); return; }
      if (!result.success || result.dependenciesVerified !== true || result.inputPreparation) {
        setPreview({ ...draft, state: 'unavailable', reason: result.inputPreparation ? 'Compilation inputs need a choice. Compile the current draft first.' : result.diagnostics.map(d => d.message).join(' ').slice(0, 1500) || 'Compilation did not produce a verified PDF.' }); return;
      }
      const valid = await window.editor.validateBuild({ projectId: captured.projectId, buildId: result.id, text: candidate.text });
      if (!alive()) return;
      if (!valid || !unchanged()) { setPreview({ ...draft, state: 'unavailable', reason: 'The draft, proposal or compilation inputs changed. Refresh the preview.' }); return; }
      const location = await window.editor.locatePdf({ projectId: captured.projectId, buildId: result.id, text: candidate.text, from: candidate.from, to: candidate.to });
      if (!alive()) return;
      if (!unchanged() || location.kind !== 'mapped') { setPreview({ ...draft, state: 'unavailable', reason: !unchanged() ? 'The draft or proposal changed. Refresh the preview.' : 'The changed passage has no usable PDF location. Use the text diff.' }); return; }
      setPreviewPosition({ page: location.page, zoom: pdfPosition.zoom });
      const ready: PreviewState = { ...draft, build: result, state: 'ready', jump: { ...location, requestId: ++pdfRequest.current, persistent: true } };
      previewCache.current = ready; setPreview(ready);
    } catch (e) { if (alive()) setPreview({ ...draft, state: 'unavailable', reason: errorText(e) }); }
    finally {
      if (previewJob.current === job) previewJob.current = null;
      if (job.cancelled && !gate.current.closing) setPreview(previous => previous?.state === 'building' ? { ...previous, state: 'unavailable', reason: 'Preview cancelled.' } : previous);
      setBusy(false); done();
    }
  }
  async function compile(acceptId?: string, keyboardRail?: HTMLElement, options?: { selectedPaths?: string[]; limits?: BuildInputLimits; acceptIds?: string[] }) {
    const captured = input(), editor = view.current; if (!captured || !editor || busy) return;
    if (docMode === 'text' && documentMode(captured.text) !== 'latex') { setNotice('This document is in Text mode. Add a preamble to create a PDF.'); return; }
    leavePreview(); setRepresentation('pdf'); setDocMode('latex');
    let candidate = captured.text;
    const ids = options?.acceptIds ?? (acceptId ? [acceptId] : []);
    const selected = ids.map(id => captured.review.comments.find(c => c.id === id)), c = selected[0];
    const stamp = JSON.stringify(selected);
    try { if (ids.length) { const tr = editor.state.update(applyProposals(editor.state, ids)); validateTransaction(tr); candidate = tr.newDoc.toString(); } } catch (e) { setError(errorText(e)); return; }
    const done = gate.current.begin('build'); if (!done) return;
    const job = { cancelled: false }; buildRun.current = job;
    const stopped = () => job.cancelled || gate.current.closing;
    if (keyboardRail) focusAfterCommit.current = { element: keyboardRail, projectId: captured.projectId, waitForBuild: true };
    let applied = false;
    setWarningAcceptance(null); setBusy(true); setError(''); setStatus(c ? `Checking ${ids.length === 1 ? 'the complete suggestion' : `${ids.length} suggestions together`}…` : 'Compiling the current source…');
    try {
      await flush();
      if (stopped()) return;
      const result = await window.editor.compile({ projectId: captured.projectId, text: candidate, engine, selectedPaths: options?.selectedPaths ?? approvedBuildInputs.current, limits: options?.limits });
      if (stopped() || projectRef.current?.id !== captured.projectId) return;
      setLastAttempt(result);
      if (result.inputPreparation) {
        setBuildRetry({ id: result.id, preparation: result.inputPreparation, source: captured.text, candidate, acceptId, acceptIds: ids, comment: stamp });
        setStatus(c ? 'Suggestion not applied · check compilation inputs' : 'Check compilation inputs'); setError(''); return;
      }
      setBuildRetry(null);
      if (!result.success) { setStatus('Compilation failed'); setError(c ? 'Compilation failed. No suggestion was applied; the previous PDF is still available.' : 'Compilation failed. The last successful PDF is still available.'); return; }
      if (c && !result.clean) {
        setCandidateBuild(result); setStatus(acceptanceWarning(result));
        setError(result.dependenciesVerified === true ? 'Inspect the candidate PDF and build details, then choose Apply despite warnings to proceed deliberately.' : 'Compilation inputs are not verified. Resolve the input warnings before checked acceptance, or use Accept to apply an individual suggestion without compiling.');
        if (result.dependenciesVerified === true) setWarningAcceptance({ projectId: captured.projectId, source: captured.text, candidate, ids, comments: stamp, build: result });
        return;
      }
      // The dependency snapshot matters for ordinary Compile too, including changes
      // made while TeX was running. Keep its PDF viewable without claiming it is current.
      const valid = await window.editor.validateBuild({ projectId: captured.projectId, buildId: result.id, text: candidate });
      if (stopped() || projectRef.current?.id !== captured.projectId) return;
      if (c) {
        const now = ids.map(id => view.current?.state.field(commentsField).find(item => item.id === id));
        const unchanged = view.current === editor && editor.state.doc.toString() === captured.text && JSON.stringify(now) === stamp;
        if (!valid || !unchanged) { setStatus('Source or proposal changed during the check'); setError('Nothing was applied. Check the current suggestion again.'); return; }
        const transaction = editor.state.update(applyProposals(editor.state, ids));
        validateTransaction(transaction);
        await gate.current.commit(async () => {
          if (stopped()) return;
          // Publish the author-approved edit as one undoable transaction before
          // recording it. A failed write leaves the actual edit visible, never a
          // hidden candidate ahead of the editor. Close waits for this operation.
          editor.dispatch(transaction); applied = true;
          for (const id of ids) traceInteraction('accept', { projectId: captured.projectId, commentId: id, mode: 'with-compile', outcome: 'complete' });
          await flush();
        });
        if (!applied) return;
        if (acceptId && ids.length === 1) { setInspection({ id: acceptId, next: nextCommentId(captured.review.comments, acceptId, 1, false, laterOnly) }); revealPdf(); } else move(1);
        setStatus(`${ids.length === 1 ? 'Suggestion' : `${ids.length} suggestions`} applied · inspect the PDF, then Next · source not yet saved`);
      } else setStatus(!valid ? 'Compiled snapshot · project inputs changed during compilation' : result.clean ? 'Compiled successfully' : 'Compiled with warnings');
      setBuild(result); setPdfText(candidate); setDependencyStale(!valid); setViewCandidate(false); if (c) setCandidateBuild(null); if (!c) setPdfOpen(true);
      if (options?.selectedPaths) approvedBuildInputs.current = options.selectedPaths;
      if (!c && result.inputSelection?.mode === 'dependencies') setStatus(`Prepared ${result.inputSelection.fileCount} required files, ${(result.inputSelection.totalBytes / 1_000_000).toFixed(1)} MB · ${result.clean ? 'compiled successfully' : 'compiled with warnings'}`);
      displayedBuild.current = result;
      if (acceptId && ids.length === 1) {
        const appliedComment = editor.state.field(commentsField).find(item => item.id === acceptId);
        if (appliedComment && appliedComment.to > appliedComment.from) {
          const request = ++pdfRequest.current;
          try { const location = await window.editor.locatePdf({ projectId: captured.projectId, buildId: result.id, text: candidate, from: appliedComment.from, to: appliedComment.to });
            if (!stopped() && request === pdfRequest.current && editor.state.doc.toString() === candidate && location.kind === 'mapped') { setPdfPosition(p => ({ ...p, page: location.page })); setPdfJump({ ...location, requestId: request, persistent: true }); }
          } catch { /* The accepted source/PDF remain usable without a mapped marker. */ }
        }
      }
      return result;
    } catch (e) { if (!job.cancelled || applied) { setError(applied ? 'The suggestion is applied in the editor, but recovery could not be saved. Keep the window open; retry Save, export the source, or Undo. ' + errorText(e) : errorText(e)); setStatus(applied ? 'Suggestion applied · recovery needs attention' : 'Ready'); } } finally {
      if (job.cancelled && !applied && !gate.current.closing) setStatus('Compilation cancelled · suggestion not applied');
      if (buildRun.current === job) buildRun.current = null;
      setBusy(false); done();
    }
  }
  function acceptAll() {
    const editor = view.current; if (!editor || busy || gate.current.locked) return;
    const plan = bulkAcceptancePlan(editor.state.doc.toString(), editor.state.field(commentsField));
    if (!plan.ids.length) return;
    if (docMode === 'text') {
      try { const tr = editor.state.update(applyProposals(editor.state, plan.ids)); validateTransaction(tr); editor.dispatch(tr); leavePreview(); move(1); setStatus(`${plan.ids.length} suggestions applied · one Undo restores them · Save writes the file`); }
      catch (e) { setError(errorText(e)); }
    } else void compile(undefined, undefined, { acceptIds: plan.ids });
  }
  async function applyDespiteWarnings() {
    const receipt = warningAcceptance, editor = view.current;
    if (!receipt || !editor || busy || !receipt.build.success || receipt.build.dependenciesVerified !== true) return;
    const unchanged = () => projectRef.current?.id === receipt.projectId && view.current === editor && editor.state.doc.toString() === receipt.source && JSON.stringify(receipt.ids.map(id => editor.state.field(commentsField).find(c => c.id === id))) === receipt.comments;
    const done = gate.current.begin('build'); if (!done) return;
    const job = { cancelled: false }; buildRun.current = job; let applied = false;
    setBusy(true); setError('');
    try {
      if (!unchanged()) throw new Error('The source or suggestions changed. Compile the current suggestions again; nothing was applied.');
      const valid = await window.editor.validateBuild({ projectId: receipt.projectId, buildId: receipt.build.id, text: receipt.candidate });
      if (job.cancelled || gate.current.closing) return;
      if (!valid || !unchanged()) throw new Error('The source, suggestions or compilation inputs changed. Compile again; nothing was applied.');
      const tr = editor.state.update(applyProposals(editor.state, receipt.ids)); validateTransaction(tr);
      if (tr.newDoc.toString() !== receipt.candidate) throw new Error('The combined suggestion changed. Compile again; nothing was applied.');
      await gate.current.commit(async () => {
        if (job.cancelled) return;
        editor.dispatch(tr); applied = true; setWarningAcceptance(null);
        for (const id of receipt.ids) traceInteraction('accept', { projectId: receipt.projectId, commentId: id, mode: 'despite-warnings', outcome: 'complete' });
        await flush();
      });
      if (!applied) return;
      setBuild(receipt.build); setPdfText(receipt.candidate); setDependencyStale(false); setViewCandidate(false); setCandidateBuild(null); setPdfOpen(true); displayedBuild.current = receipt.build;
      if (receipt.ids.length === 1) { const id = receipt.ids[0]; setInspection({ id, next: nextCommentId(editor.state.field(commentsField), id, 1, false, laterOnly) }); revealPdf(); } else move(1); setStatus(`${receipt.ids.length === 1 ? 'Suggestion' : `${receipt.ids.length} suggestions`} applied despite warnings · Undo available · source not yet saved`);
    } catch (e) { setError((applied ? 'The changes are applied, but recovery could not be saved. Keep the window open; retry Save, export or Undo. ' : '') + errorText(e)); }
    finally { if (job.cancelled && !applied) setStatus('Acceptance cancelled · source unchanged'); if (buildRun.current === job) buildRun.current = null; setBusy(false); done(); }
  }
  async function buildAssistance(preview?: BuildInputHelpPreview) {
    const retry = buildRetry, p = projectRef.current;
    if (!retry || !p || view.current?.state.doc.toString() !== retry.source || (retry.acceptIds.length > 0 && JSON.stringify(retry.acceptIds.map(id => view.current?.state.field(commentsField).find(c => c.id === id))) !== retry.comment)) throw new Error('The draft or suggestion changed. Compile again first.');
    if (busy || aiBusy) throw new Error('Wait for the current operation.');
    const done = gate.current.begin('build'); if (!done) throw new Error('Wait for the current operation.');
    const doneCodex = preview ? gate.current.begin('codex') : undefined;
    if (preview && !doneCodex) { done(); throw new Error('Wait for the current Codex request.'); }
    const epoch = buildHelpEpoch.current, codexEpoch = codexCancelEpoch.current;
    setBusy(true); if (preview) { setCodexTask('file check'); setAiBusy(true); }
    setStatus(preview ? 'Codex is proposing compilation inputs…' : 'Preparing a local request preview…');
    try {
      const input = { projectId: p.id, text: retry.candidate };
      const result = preview ? await window.editor.askBuildHelp({ ...input, previewId: preview.id }) : await window.editor.previewBuildHelp(input);
      if (gate.current.closing || epoch !== buildHelpEpoch.current || codexEpoch !== codexCancelEpoch.current) throw new Error('Build assistance cancelled.');
      setStatus(preview ? 'Inspect the proposed file list before compiling' : 'Request prepared locally · Codex has not been called'); return result;
    } finally { setBusy(false); if (preview) setAiBusy(false); doneCodex?.(); done(); }
  }
  function stopPendingPdfNavigation() { pdfRequest.current++; followPending.current = null; followTasks.current.clear(); setPdfLocating(false); setPdfNavigation(null); }
  // Reading or zooming cancels pending jumps, while the selected comment's
  // already mapped marker stays. Source/selection/build changes still clear it.
  function cancelPdfNavigation() { stopPendingPdfNavigation(); setPdfJump(null); }
  function toggleComparison() { setPdfReview(false);
    cancelPdfNavigation();
    if (compareOpen) returnToSource();
    else { setCompareOpen(true); setReviewOpen(false); }
  }
  function revealComments(focus = false) { setCommentsHidden(false); if (layout === 'writing') setLayout('auto'); if (focus) setCompareOpen(false); if (focus) requestAnimationFrame(() => document.querySelector<HTMLElement>('.review-rail')?.focus({ preventScroll: true })); }
  function toggleComments() {
    stopPendingPdfNavigation();
    if (commentsHidden) revealComments(true);
    else {
      setCommentsHidden(true);
      // Focus the way back without changing the chosen layout or Classic surface.
      if (document.activeElement?.closest('.review-rail')) requestAnimationFrame(() =>
        document.querySelector<HTMLElement>(classic ? '.classic-comments-toggle' : '.restore-comments')?.focus({ preventScroll: true }));
    }
  }
  function stopReview() { void (sectionRun.current ? sectionRun.current.stop() : cancelCodex()).catch(e => setError(errorText(e))); }
  function togglePdf() { if (showPdf) closePdf(); else revealPdf(); }
  function closePdf() { setClassicSurface('source'); cancelPdfNavigation(); setPdfOpen(false); setCompactTab('source'); }
  function changeLayout(next: WorkspaceState['layout']) { setPdfReview(false); setClassic(false); setCompareOpen(false); captureWorkspace(); stopPendingPdfNavigation(); setLayout(next); setCommentsHidden(next === 'writing'); if (next !== 'source-comments') setPdfOpen(true); }
  function switchSurface(next: WorkspaceState['compactTab']) { captureWorkspace(); stopPendingPdfNavigation(); setCompactTab(next); }
  function revealSource(focus = false) { setPdfReview(false); if (classic) setClassicSurface('source'); captureWorkspace(); setCompactTab('source'); if (!classic && layout === 'pdf-comments') setLayout('source-comments'); if (focus) requestAnimationFrame(() => view.current?.focus()); }
  function goToSource(from: number, to = from, remember = true) {
    const editor = view.current, paper = projectRef.current;
    if (!editor || !paper || from < 0 || to < from || to > editor.state.doc.length) return;
    const document = editor.state.doc;
    if (remember) rememberNavigation();
    revealSource();
    // The layout first restores its reading position; an explicit destination
    // must win afterwards. Ignore callbacks belonging to an old paper or draft.
    requestAnimationFrame(() => {
      if (view.current !== editor || projectRef.current !== paper || editor.state.doc !== document || gate.current.closing) return;
      editor.dispatch({ selection: { anchor: from, head: to }, annotations: restoringWorkspace.of(true), effects: EditorView.scrollIntoView(from, { y: 'center' }) });
      editor.focus();
    });
  }
  function openWorkspacePdf(role: 'draft' | 'candidate') {
    leavePreview(); cancelPdfNavigation(); setPdfReview(false); setCompareOpen(false); setRepresentation('pdf');
    setViewCandidate(role === 'candidate'); displayedBuild.current = role === 'candidate' ? candidateBuild : build;
    revealPdf();
  }
  function revealPdf() { if (classic) setClassicSurface('pdf'); captureWorkspace(); setPdfOpen(true); setCompactTab('pdf'); if (!classic && layout === 'source-comments') setLayout('pdf-comments'); }
  function navigationBookmark(): NavigationBookmark | null {
    const saved = captureWorkspace();
    if (!saved) return null;
    return { source: { ...saved.workspace.source }, pdfBuildId: displayedBuild.current?.id,
      pdf: { ...(ordinaryPdfFind.current?.position() ?? pdfPosition) }, layout, compactTab, classicSurface, pdfOpen, compareOpen, pdfReview, representation };
  }
  function rememberNavigation(bookmark = navigationBookmark()) {
    if (!bookmark) return;
    navigationHistory.current.push(bookmark); setCanGoBack(true);
  }
  function navigationBack() {
    if (gate.current.locked) return;
    const saved = navigationHistory.current.pop(), editor = view.current;
    setCanGoBack(navigationHistory.current.size > 0);
    if (!saved || !editor) return;
    cancelPdfNavigation(); setSourcePeek(null); setOutlineOpen(false);
    lastSource.current = saved.source; restoredSource.current = saved.source;
    setLayout(saved.layout); setCompactTab(saved.compactTab); setClassicSurface(saved.classicSurface);
    setPdfOpen(saved.pdfOpen); setCompareOpen(saved.compareOpen); setPdfReview(saved.pdfReview); setRepresentation(saved.representation);
    if (saved.pdfBuildId === displayedBuild.current?.id) {
      if (preview?.build) setPreviewPosition(saved.pdf); else if (viewCandidate) setCandidatePosition(saved.pdf); else setPdfPosition(saved.pdf);
    }
    requestAnimationFrame(() => {
      if (view.current !== editor || gate.current.closing || !editor.dom.getClientRects().length) return;
      restoreSourcePosition(editor, saved.source); restoredSource.current = null;
    });
  }
  function chooseOutline(entry: OutlineEntry) {
    setOutlineOpen(false);
    if (pdfReview) {
      rememberNavigation(); setSourcePeek({ text, from: entry.from, to: entry.to, title: 'Current draft', current: true });
    } else goToSource(entry.from, entry.to);
  }
  async function showLatexFromPdf(point: PdfSourcePoint, snapshot?: { text: string; title: string }) {
    const captured = input();
    if (!captured || gate.current.locked || busy) return;
    const request = ++pdfRequest.current, origin = navigationBookmark(), snapshotIdentity = snapshotView.current;
    const source = snapshot?.text ?? captured.text;
    setPdfLocating(true); setPdfNavigation(null);
    try {
      const result = await window.editor.locateSource({ ...point, projectId: captured.projectId, text: source });
      if (snapshot && snapshotView.current !== snapshotIdentity || request !== pdfRequest.current || gate.current.closing || captured.projectId !== projectRef.current?.id || view.current?.state.doc.toString() !== captured.text || !snapshot && displayedBuild.current?.id !== point.buildId) return;
      if (result.kind !== 'mapped') {
        setPdfNavigation({ reason: result.reason }); return;
      }
      if (origin) rememberNavigation(origin);
      if (pdfReview || snapshot) setSourcePeek({ text: source, from: result.from, to: result.to, title: snapshot?.title ?? 'Current draft', current: source === captured.text });
      else goToSource(result.from, result.to, false);
    } catch (e) { if (request === pdfRequest.current && (!snapshot || snapshotView.current === snapshotIdentity)) setPdfNavigation({ reason: errorText(e) }); }
    finally { if (request === pdfRequest.current) setPdfLocating(false); }
  }
  function changeFollowing(value: boolean) { cancelPdfNavigation(); setFollowComments(value); }
  useEffect(() => {
    const pending = followPending.current;
    if (!pending || busy || locked || !pdfOpen) return;
    followPending.current = null;
    if (representation !== 'pdf' || preview || !followComments || viewCandidate || pending.projectId !== projectRef.current?.id || pending.id !== activeRef.current) return;
    const captured = input(), c = captured?.review.comments.find(c => c.id === pending.id);
    if (!captured || !c) return;
    if (!['current', 'stale'].includes(c.validity) || c.to <= c.from || c.to > captured.text.length) { setPdfNavigation({ reason: 'This comment has no confirmed current passage to show in the PDF.' }); return; }
    const request = pdfRequest.current;
    followTasks.current.replace(async () => {
      if (request !== pdfRequest.current || gate.current.closing || projectRef.current?.id !== pending.projectId || activeRef.current !== pending.id) return;
      await navigatePdf({ projectId: pending.projectId, text: captured.text, from: c.from, to: c.to }, false, true);
    });
  }, [followRevision, busy, locked, pdfOpen, followComments, viewCandidate, representation, preview]);
  function showInPdf(passage?: { from: number; to: number }) {
    const origin = navigationBookmark();
    openWorkspacePdf('draft');
    const captured = input(), selection = view.current?.state.selection.main;
    if (!captured || !selection) return;
    cancelPdfNavigation();
    void navigatePdf({ projectId: captured.projectId, text: captured.text, from: passage?.from ?? selection.from, to: passage?.to ?? selection.to }, false, false, origin);
  }
  async function navigatePdf(target: PdfTarget, forceCompile = false, automatic = false, origin = navigationBookmark()) {
    if (gate.current.locked || busy) return;
    const request = ++pdfRequest.current;
    setPdfLocating(true); setPdfNavigation(null); setPdfJump(null);
    const current = () => pdfRequest.current === request && !gate.current.closing && projectRef.current?.id === target.projectId && view.current?.state.doc.toString() === target.text;
    try {
      const shown = forceCompile ? await compile() : displayedBuild.current;
      if (!current()) return;
      if (!shown) { if (!forceCompile) setPdfNavigation({ reason: 'Compile the current draft to show this passage in a PDF.', target }); return; }
      const result = await window.editor.locatePdf({ ...target, buildId: shown.id });
      if (!current() || displayedBuild.current?.id !== shown.id) return;
      if (result.kind !== 'mapped') { setPdfNavigation({ reason: result.reason, ...(result.kind === 'compile' ? { target } : {}) }); return; }
      if (!automatic && origin) rememberNavigation(origin);
      setCompareOpen(false); setPdfOpen(true); if (!automatic) revealPdf(); setPdfPosition(previous => ({ ...previous, page: result.page })); setPdfJump({ ...result, requestId: request, persistent: automatic });
      if (!automatic) setStatus('Passage shown in the displayed PDF · approximate typeset region');
    } catch (e) { if (current()) setPdfNavigation({ reason: errorText(e) }); }
    finally { if (pdfRequest.current === request) setPdfLocating(false); }
  }
  async function acceptWithoutCompile(id: string, keyboardRail?: HTMLElement) {
    const captured = input(), editor = view.current;
    if (!captured || !editor || busy) return;
    const c = captured.review.comments.find(item => item.id === id);
    if (!c) { setError('This suggestion is no longer available.'); return; }
    // Share the acceptance/build slot so a checked candidate cannot race this edit.
    const done = gate.current.begin('build'); if (!done) return;
    if (keyboardRail) focusAfterCommit.current = { element: keyboardRail, projectId: captured.projectId, waitForBuild: true };
    let applied = false; const began = performance.now();
    setBusy(true); setError(''); setStatus('Applying the suggestion without compiling…');
    try {
      const candidate = changedText(captured.text, proposalChanges(captured.text, c));
      await flush();
      if (gate.current.closing) return;
      const now = view.current?.state.field(commentsField).find(item => item.id === id);
      if (view.current !== editor || projectRef.current?.id !== captured.projectId || editor.state.doc.toString() !== captured.text || JSON.stringify(now) !== JSON.stringify(c))
        throw new Error('The source or proposal changed. Nothing was applied; review the current suggestion again.');
      const transaction = editor.state.update(applyProposal(editor.state, id));
      validateTransaction(transaction);
      const updated = transaction.state.field(commentsField);
      if (transaction.newDoc.toString() !== candidate || updated.find(item => item.id === id)?.decision !== 'applied')
        throw new Error('The suggestion could not be applied within the editor limits. The source was kept.');
      await gate.current.commit(async () => {
        editor.dispatch(transaction); applied = true;
        // Keep the previous source PDF; its existing source comparison marks it older.
        setViewCandidate(false); setCandidateBuild(null); setLastAttempt(null); setWarningAcceptance(null);
        await flush();
      });
      move(1);
      setStatus('Applied');
    } catch (e) {
      setError(applied ? 'The suggestion is applied without compiling and is undoable, but recovery could not be saved. Retry Save or export your source. ' + errorText(e) : errorText(e));
      setStatus(applied ? 'Suggestion applied without compiling · recovery needs attention' : 'Suggestion was not applied');
    } finally { traceInteraction('accept', { projectId: captured.projectId, commentId: id, outcome: applied ? 'complete' : 'error', elapsedMs: performance.now() - began }); setBusy(false); done(); }
  }
  async function cancelPreamble() {
    if (!preambleRun.current) return;
    preambleRun.current.cancelled = true;
    await Promise.all([window.editor.cancelBuild(), window.editor.cancelCodex()]);
  }
  async function addPreambleAndCompile() {
    const captured = input(), editor = view.current;
    if (!captured || !editor || busy || aiBusy || effortBusy || preambleRun.current) return;
    try {
      if (captured.text.length > 120000) throw new Error('Use a draft of at most 120,000 characters for Codex preamble generation.');
      preambleContext(captured.text);
    } catch (e) { setError(errorText(e)); return; }
    const doneBuild = gate.current.begin('build'); if (!doneBuild) return;
    const doneCodex = gate.current.begin('codex'); if (!doneCodex) { doneBuild(); return; }
    const job = { cancelled: false }; preambleRun.current = job;
    const stopped = () => job.cancelled || gate.current.closing;
    const unchanged = () => view.current === editor && projectRef.current?.id === captured.projectId && editor.state.doc.toString() === captured.text;
    let applied = false;
    setBusy(true); setAiBusy(true); setPreambleBusy(true); setError('');
    try {
      await flush();
      for (let attempt = 0; attempt < 1; attempt++) {
        if (stopped()) return;
        if (!unchanged()) throw new Error('The source changed. Ask Codex again for the current draft; nothing was applied.');
        setStatus('Codex is preparing a preamble…');
        const proposal = await window.editor.generatePreamble({ projectId: captured.projectId, text: captured.text, engine });
        if (stopped()) return;
        if (!unchanged()) throw new Error('The source changed while Codex was working. Nothing was applied.');
        if (proposal.needsInput) { setStatus('Preamble needs your input'); setError('Codex needs your input: ' + proposal.needsInput + ' The source is unchanged.'); return; }
        const changes = preambleChanges(captured.text, proposal), candidate = changedText(captured.text, changes);
        setStatus('Checking the Codex preamble with LaTeX…');
        const result = await window.editor.compile({ projectId: captured.projectId, text: candidate, engine });
        if (stopped()) return;
        if (!unchanged()) throw new Error('The source changed during compilation. Nothing was applied.');
        setLastAttempt(result);
        if (result.dependenciesVerified === false) throw new Error('The build used unsupported or unverified inputs. Check Build details and use a self-contained paper folder. Its log was not sent for automatic preamble repair.');
        if (!result.success || !result.clean) {
          if (result.success) setCandidateBuild(result);
          throw new Error('The preamble did not pass its one compilation check. Nothing was applied. See Build details.');
        }
        const valid = await window.editor.validateBuild({ projectId: captured.projectId, buildId: result.id, text: candidate });
        if (stopped()) return;
        if (!valid || !unchanged()) throw new Error('The source or its inputs changed during the check. Nothing was applied.');
        const transaction = editor.state.update({ changes, annotations: isolateHistory.of('full') });
        validateTransaction(transaction);
        if (transaction.newDoc.toString() !== candidate) throw new Error('The additions could not be installed. The source was kept.');
        await gate.current.commit(async () => {
          if (changes.length) { editor.dispatch(transaction); applied = true; }
          setBuild(result); setPdfText(candidate); setDependencyStale(false); setViewCandidate(false); setCandidateBuild(null); setPdfOpen(true);
          await flush();
        });
        setNotice((applied ? 'Codex added a preamble; LaTeX compilation passed. Your pasted text is unchanged. Undo removes the additions; Save writes the document. ' : 'The existing preamble passed compilation. ') + proposal.explanation);
        setDocMode('latex'); setRepresentation('pdf'); leavePreview();
        setStatus(applied ? 'Preamble added and compiled · source not yet saved' : 'Existing preamble compiled successfully');
        return;
      }
      setStatus('Preamble still needs attention');
      setError('The preamble could not be checked. Nothing was applied. See Build details; original definitions or references may be needed.');
    } catch (e) {
      if (!stopped()) { setError(applied ? 'The preamble is applied and undoable, but recovery could not be saved. Retry Save or export your source. ' + errorText(e) : errorText(e)); setStatus(applied ? 'Preamble applied · recovery needs attention' : 'Preamble was not applied'); }
    } finally {
      if (job.cancelled && !applied && !gate.current.closing) setStatus('Preamble request cancelled · source unchanged by this action');
      preambleRun.current = null; setPreambleBusy(false); setBusy(false); setAiBusy(false); doneCodex(); doneBuild();
    }
  }
  function doHistory(forward = false) {
    const editor = view.current; if (!editor || gate.current.locked) return false;
    const beforeState = editor.state, before = beforeState.field(commentsField);
    if (!(forward ? redo : undo)(editor) || editor.state === beforeState) return false;
    traceInteraction(forward ? 'redo' : 'undo', { projectId: projectRef.current?.id });
    const beforeMode = documentMode(beforeState.doc.toString()), afterMode = documentMode(editor.state.doc.toString());
    if (beforeMode !== afterMode) { setDocMode(afterMode); setRepresentation(afterMode === 'text' ? 'text' : 'pdf'); setPdfOpen(true); }
    const after = editor.state.field(commentsField), id = historyCommentId(before, after, activeRef.current);
    if (after.some(c => c.id === id && c.decision !== 'open')) { historyRef.current = true; setShowHistory(true); }
    const restored = after.find(c => c.id === id); laterRef.current = !!restored?.later && restored.decision === 'open'; setLaterOnly(laterRef.current);
    choose(visibleCommentId(after, id, historyRef.current, laterRef.current)); setNotice(''); setStatus(forward ? 'Redid the last edit' : 'Undid the last edit'); return true;
  }
  function menuHistory(forward: boolean, fieldsOnly = false) {
    if (gate.current.locked) return;
    // Proposal, note and Find fields keep their own native text-edit history.
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) document.execCommand(forward ? 'redo' : 'undo');
    else if (!fieldsOnly) doHistory(forward);
  }
  async function saveInstructions(instructions = paperInstructions) {
    const p = projectRef.current; if (!p || aiBusy) return;
    const done = gate.current.begin('instructions'); if (!done) return;
    try {
      const preferences = { localEditsOnly, preserveVoice };
      await window.editor.setPaperGuidance(p.id, instructions, preferences);
      if (projectRef.current?.id !== p.id) return;
      p.paperInstructions = instructions; delete p.unconfirmedInstructions; p.editPreferences = preferences;
      setPaperInstructions(instructions); setSavedInstructions(instructions); setSavedPreferences(preferences);
      setStatus('Paper instructions saved');
    }
    catch (e) { setError(errorText(e)); } finally { done(); }
  }
  function resizePane(index: number, pixels: number, neighbor = index + 1) {
    const width = workspace.current?.clientWidth ?? window.innerWidth;
    setPaneSizes(old => { const next = [...old], visibleSum = arrangement === 'three' ? 1 : old[index] + old[neighbor], delta = pixels / width * visibleSum;
      const minimum = (i: number) => [220, 300, 300][i] / width * visibleSum;
      const bounded = Math.max(minimum(index) - old[index], Math.min(old[neighbor] - minimum(neighbor), delta)); next[index] += bounded; next[neighbor] -= bounded; return next; });
  }
  async function clearBuilds() {
    const done = gate.current.begin('cleanup'); if (!done) return;
    try { const result = await window.editor.clearOldBuilds([build?.id, candidateBuild?.id, preview?.build?.id, changesExport?.id, ...pdfReviewBuilds].filter((id): id is string => !!id)); setStatus(`Removed ${result.removed} older builds; kept current and recent PDFs`); }
    catch (e) { setError(errorText(e)); } finally { done(); }
  }
  function showAttachments(returnToReview = false, paste = false) {
    attachmentReturnReview.current = returnToReview; setReviewOpen(false); setAttachmentsOpen(true);
    if (paste) setPasteRequest(value => value + 1);
  }
  function closeAttachments() { setAttachmentsOpen(false); if (attachmentReturnReview.current) setReviewOpen(true); attachmentReturnReview.current = false; }
  function focusDiscussion() {
    traceInteraction('discussion-open', { projectId: projectRef.current?.id, commentId: activeRef.current ?? undefined });
    if (!active) return;
    setNotesOpen(true); requestAnimationFrame(() => document.getElementById('reply')?.focus());
  }
  async function cancelCodex() { codexCancelEpoch.current++; await window.editor.cancelCodex(); }
  async function cancelAnchorRepair() { anchorCancelEpoch.current++; await window.editor.cancelAnchorRepair(); }
  async function prepareFeedback(values: Omit<PrepareFeedback, 'projectId' | 'text'>) {
    const captured = input(); if (!captured) throw new Error('Open a paper first.');
    const done = gate.current.begin('results'); if (!done) throw new Error('Wait for the current operation.');
    try { await flush(); return await window.editor.prepareFeedback({ ...values, projectId: captured.projectId, text: captured.text }); }
    finally { done(); }
  }
  async function convertFeedback(record: FeedbackRecord, all: boolean, onBatch: (saved: FeedbackRecord) => void) {
    const epoch = codexCancelEpoch.current;
    const captured = input(); if (!captured) throw new Error('Open a paper first.');
    const done = gate.current.begin('codex'); if (!done || aiBusy) { done?.(); throw new Error('Wait for the current Codex request.'); }
    setCodexTask('feedback conversion'); setAiBusy(true); setError('');
    try { await flush(); if (gate.current.closing || epoch !== codexCancelEpoch.current) throw new Error('Feedback request cancelled before sending.');
      let result = record;
      do {
        setContextText(JSON.stringify(feedbackBatchContext(result), null, 2));
        result = await window.editor.resumeFeedback({ projectId: captured.projectId, id: record.id, all: false });
        if (projectRef.current?.id !== captured.projectId) break;
        onBatch(result);
        if (autoAddRef.current && !gate.current.closing) {
          const current = input();
          if (current?.projectId === captured.projectId) {
            const incoming = feedbackComments(result, current.text, current.review.comments);
            if (incoming.length) { appendReview(incoming, false, true); await flush(); }
          }
        }
        if (gate.current.closing || epoch !== codexCancelEpoch.current) break;
      } while (all && result.status !== 'complete');
      setStatus(autoAddRef.current ? 'Feedback batches saved · inspect item outcomes' : 'Feedback batch saved · choose which comments to add'); return result;
    } finally { setAiBusy(false); done(); }
  }
  async function adoptFeedback(record: FeedbackRecord, ids: string[], expectedText: string) {
    const captured = input(); if (!captured || captured.text !== expectedText) throw new Error('The draft changed. Inspect the updated comment locations before adding them.');
    const done = gate.current.begin('results'); if (!done) throw new Error('Wait for the current operation.');
    try {
      const incoming = feedbackComments(record, captured.text, captured.review.comments).filter(c => ids.includes(c.id));
      if (!incoming.length) return;
      appendReview(incoming, true); await flush(); setStatus(incoming.length + ' comments added · Undo removes this import; the raw feedback is retained');
    }
    finally { done(); }
  }
  async function reconnectReview() {
    const projectId = projectRef.current?.id;
    if (!projectId || busy || aiBusy || locked) return;
    const done = gate.current.begin('codex'); if (!done) return;
    setAiBusy(true);
    try {
      await window.editor.reconnectReview(projectId);
      if (gate.current.closing || projectRef.current?.id !== projectId) return;
      setReviewMode('continue'); setReviewNeedsReconnect(false); setReviewHasConversation(true);
      setReviewConnectionVersion(value => value + 1); setError(''); setReviewOpen(true);
      setStatus('Review reconnected · Saved history is available · Continue review when ready');
    } catch (e) { if (!gate.current.closing) setError(errorText(e)); }
    finally { setAiBusy(false); done(); }
  }
  function closeReviewForm() {
    setReviewOpen(false);
    reviewOpener.current?.focus({ preventScroll: true });
  }
  function toggleReview(opener: HTMLButtonElement) {
    if (reviewOpen) { closeReviewForm(); return; }
    reviewOpener.current = opener;
    setReviewScope(view.current?.state.selection.main.empty ? 'document' : 'selection');
    setReviewOptionsOpen(false); setReviewOpen(true);
  }
  function reviewRequest() {
    const captured = input(), selection = view.current?.state.selection.main;
    if (!captured || !selection) throw new Error('Open a paper first.');
    if (reviewScope === 'selection' && selection.empty) throw new Error('Select a passage or choose Whole document before reviewing.');
    const reference = baseline ?? projectRef.current?.sessionBaseline;
    if (reviewChanges) {
      if (!reference) throw new Error('Choose a comparison version first.');
      changedReview(reference.text, captured.text, reference.name);
    }
    return { ...(reviewChanges ? { changesSince: reference!.sourceHash } : {}), projectId: captured.projectId, text: captured.text, from: reviewScope === 'selection' ? selection.from : 0, to: reviewScope === 'selection' ? selection.to : captured.text.length, instructions, conversationMode: nextReviewMode, localEditsOnly, autoAddComments, attachmentPreviewId: attachmentPreview?.id, requestId: crypto.randomUUID() };
  }
  function previewContext(reply = false) {
    try {
      const captured = input(); if (!captured) return;
      const payload = reply && active ? replyContext({ projectId: captured.projectId, text: captured.text, comment: active, message: active.replyDraft.trim() || deeperQuestion }, projectRef.current?.paperInstructions, attachmentPromptContext(attachmentPreview), projectRef.current?.editPreferences) : reviewContext(reviewRequest(), projectRef.current?.paperInstructions, attachmentPromptContext(attachmentPreview), projectRef.current?.editPreferences, captured.review.comments);
      setContextText(JSON.stringify(payload, null, 2)); setContextOpen(true);
    } catch (e) { setError(errorText(e)); }
  }
  async function startSections(resume?: SavedSectionReview) {
    const captured = input(); if (!captured || (!resume && reviewScope !== 'document') || aiBusy || effortBusy || attachmentBusy || attachmentPending || guidanceDirty) return;
    try { reviewSections(resume?.text ?? captured.text); } catch (e) { setError(errorText(e)); return; }
    const done = gate.current.begin('codex'); if (!done) return;
    setCodexTask('review'); setAiBusy(true); setReviewBusy(true); setCommentsHidden(false); setError(''); setReviewOpen(false); setSectionProgress(null); setReviewOutcome(null);
    const requestIds: string[] = [];
    let outcome: ReviewOutcome = 'complete';
    const references = attachmentPreview;
    const runner = new SectionReview({ request: async request => {
      await flush();
      if (gate.current.closing || projectRef.current?.id !== captured.projectId) throw new Error('Review cancelled before sending.');
      setContextText(JSON.stringify(reviewContext(request, projectRef.current?.paperInstructions, attachmentPromptContext(attachmentPreview), projectRef.current?.editPreferences, input()?.review.comments), null, 2));
      requestIds.push(request.requestId!);
      return window.editor.requestReview({ ...request, attachmentPreviewId: references?.id });
    }, delivered: () => inbox.current!.refresh(), cancel: () => window.editor.cancelCodex(), changed: progress => { setSectionProgress(progress); if (progress.phase === 'failed' || progress.phase === 'stopped') outcome = progress.phase; } });
    sectionRun.current = runner;
    try {
      const saved = resume?.resumeProblem ? await window.editor.freshSectionReview(captured.projectId, resume.id)
        : resume ?? await window.editor.beginSectionReview(captured.projectId, { text: captured.text, instructions, conversationMode: nextReviewMode, localEditsOnly });
      if (gate.current.closing || projectRef.current?.id !== captured.projectId) return;
      await runner.run({ projectId: captured.projectId, text: saved.text, instructions: saved.instructions, conversationMode: saved.conversationMode, localEditsOnly: saved.localEditsOnly, autoAddComments, sectionRunId: saved.id }, saved.completed);
    }
    catch (e) { setError(errorText(e) + ' Completed sections remain available.'); }
    finally { if (!gate.current.closing && projectRef.current?.id === captured.projectId && requestIds.length && outcome !== 'complete') setReviewOutcome({ projectId: captured.projectId, requestIds, outcome }); await refreshComparison(captured.projectId); setReviewMode('continue'); sectionRun.current = null; setAiBusy(false); setReviewBusy(false); done(); }
  }
  async function requestReview(reassess?: Comment) {
    const captured = input(), editor = view.current; if (!captured || !editor || aiBusy || effortBusy || attachmentBusy || attachmentPending) return;
    const done = gate.current.begin('codex'); if (!done) return;
    const epoch = codexCancelEpoch.current;
    let requestId: string | undefined, outcome: ReviewOutcome = 'failed';
    setReviewOutcome(null);
    setCodexTask('review'); setAiBusy(true); setReviewBusy(true); setCommentsHidden(false); setError(''); setReviewOpen(false); setSectionProgress(null);
    try {
      const selected = editor.state.selection.main;
      if (reassess && (selected.empty || !captured.text.slice(selected.from, selected.to).trim())) throw new Error('Select the rewritten passage in the source first.');
      const request: ReviewRequest = reassess ? { projectId: captured.projectId, text: captured.text, from: selected.from, to: selected.to,
        reassessCommentId: reassess.id, instructions: 'Review this passage again against the original concern.', conversationMode: 'continue', localEditsOnly: true, autoAddComments: true,
        requestId: crypto.randomUUID(), attachmentPreviewId: attachmentPreview?.id } : reviewRequest();
      await flush();
      if (gate.current.closing || epoch !== codexCancelEpoch.current || projectRef.current?.id !== captured.projectId) return;
      setContextText(JSON.stringify(reviewContext(request, projectRef.current?.paperInstructions, attachmentPromptContext(attachmentPreview), projectRef.current?.editPreferences, input()?.review.comments), null, 2));
      requestId = request.requestId;
      const added = await window.editor.requestReview(request);
      outcome = 'complete';
      if (!gate.current.closing) {
        await inbox.current!.refresh();
        if (reassess && view.current?.state.doc.toString() !== captured.text) setStatus('The draft changed during reassessment. Check the result against your current wording.');
        else setStatus(reassess ? (added.length ? 'Passage reviewed again · new suggestion returned' : 'Passage reviewed again · no further edit suggested') : `Codex returned ${added.length} comments`);
      }
    } catch (e) {
      if (!gate.current.closing && epoch === codexCancelEpoch.current) { const message = errorText(e); setError(message + (/Reconnect review|Sign in for ME/.test(message) ? '' : ' Completed review results are kept in .modern-editor/documents/<document-id>/reviews.')); }
      outcome = epoch !== codexCancelEpoch.current ? 'stopped' : 'failed';
      setStatus(outcome === 'stopped' ? 'Codex review stopped' : 'Codex review failed');
    } finally { if (!gate.current.closing && projectRef.current?.id === captured.projectId && requestId && outcome !== 'complete') setReviewOutcome({ projectId: captured.projectId, requestIds: [requestId], outcome }); await refreshComparison(captured.projectId); setReviewMode('continue'); setAiBusy(false); setReviewBusy(false); done(); }
  }
  async function discuss(action: ReplyAction = 'standard') {
    const preserveDraft = action === 'alternatives' || action === 'quick-alternative' || action === 'reconsider';
    const epoch = codexCancelEpoch.current;
    const captured = input(), c = captured?.review.comments.find(c => c.id === activeRef.current), runner = sectionRun.current;
    if (!captured || !c || (action === 'standard' && !c.replyDraft.trim()) || effortBusy || attachmentBusy || attachmentPending || discussionLock.current || gate.current.locked || (aiBusy && !runner?.canDiscuss)) return;
    let message: string;
    try { message = discussionMessage({ ...c, replyDraft: action === 'quick-alternative' ? quickAlternativeQuestion : action === 'alternatives' ? alternativesQuestion : action === 'reconsider' ? deeperQuestion : c.replyDraft.trim() || quickQuestion }); } catch (e) { setError(errorText(e)); return; }
    const done = runner ? null : gate.current.begin('codex'); if (!runner && !done) return;
    setError('');
    const userMessage = { role: 'user' as const, text: message, createdAt: new Date().toISOString() };
    if (!patch(c.id, { messages: [...c.messages, userMessage], ...(preserveDraft ? {} : { replyDraft: '' }) })) { done?.(); return; }
    setCodexTask('discussion'); discussionLock.current = true; setDiscussionBusy(true); if (!runner) setAiBusy(true);
    const request = { projectId: captured.projectId, text: captured.text, comment: c, message, requestId: crypto.randomUUID(), action, attachmentPreviewId: attachmentPreview?.id };
    const began = performance.now(); let answered = false;
    traceInteraction('discussion', { projectId: captured.projectId, commentId: c.id, mode: action, outcome: 'started' });
    const perform = async () => {
      await flush(); if (gate.current.closing || epoch !== codexCancelEpoch.current || projectRef.current?.id !== captured.projectId) return;
      setContextText(JSON.stringify(replyContext(request, projectRef.current?.paperInstructions, attachmentPromptContext(attachmentPreview), projectRef.current?.editPreferences), null, 2));
      const answer = await window.editor.replyToComment(request); answered = true;
      // A background answer never opens the discussion. Its reply remains available via Discuss.
      if (!gate.current.closing) { await inbox.current!.refresh(); setStatus(answer.alternatives?.length ? 'Alternative wording ready' : 'Reply ready · open Discuss'); }
    };
    try {
      if (runner) {
        setStatus('Question queued after the current section · its comment and draft context are kept');
        if (!await runner.interrupt(perform) && !gate.current.closing) setStatus('Queued question kept in its discussion; it was not sent.');
      } else await perform();
    } catch (e) { setError(errorText(e) + ' Returned answers are kept in .modern-editor/documents/<document-id>/reviews (JSON or rejected text).'); setStatus('Discussion stopped · your message is saved'); }
    finally { traceInteraction('discussion', { projectId: captured.projectId, commentId: c.id, mode: action, outcome: answered ? 'complete' : epoch !== codexCancelEpoch.current ? 'cancelled' : 'error', elapsedMs: performance.now() - began }); discussionLock.current = false; setDiscussionBusy(false); if (!runner) setAiBusy(false); done?.(); }
  }
  function captureChat(paper: boolean): Omit<ChatInput, 'message' | 'images' | 'paper' | 'includeComment' | 'includeDiagnostics' | 'includeReferences' | 'model' | 'effort' | 'fastMode'> & { hasSelection: boolean } {
    const current = input(), editor = view.current;
    const c = editor?.state.field(commentsField).find(item => item.id === activeRef.current);
    const selected = editor?.state.selection.main;
    const line = editor && selected ? editor.state.doc.lineAt(selected.from) : null;
    const passage = selected && !selected.empty ? selected : c?.validity === 'current' ? c : line;
    return { hasSelection: !!selected && !selected.empty, projectId: paper ? current?.projectId ?? null : null, source: paper ? current?.text ?? '' : '', from: paper ? passage?.from ?? 0 : 0, to: paper ? passage?.to ?? 0 : 0, comment: c,
      editorState: { visiblePdf: pdfReview ? reviewPdfLabel : representation === 'changes' ? 'Changes PDF comparison' : preview ? previewPdfLabel : viewCandidate ? 'Candidate PDF · not applied' : freshness, pdf: viewCandidate ? 'candidate' : !build ? 'none' : dependencyStale || text !== pdfText || build.engine !== engine ? 'older' : 'current', unsaved: dirty, error: error.slice(0, 12000), compilation: lastAttempt ? JSON.stringify({ success: lastAttempt.success, clean: lastAttempt.clean, dependenciesVerified: lastAttempt.dependenciesVerified, engine: lastAttempt.engine, note: 'Latest compilation attempt; it may refer to an earlier source or candidate.', diagnostics: lastAttempt.diagnostics, outputTail: lastAttempt.log.slice(-14000) }).slice(0, 20000) : 'No compilation attempt in this window.' } };
  }
  async function sendChat(projectId: string | null, previewId: string, suggest = false) {
    if (busy || gate.current.locked) throw new Error('Wait for the current file operation before sending to Side Chat.');
    if (projectId && projectRef.current?.id !== projectId) throw new Error('The active paper changed. Preview this conversation again.');
    const done = gate.current.begin('chat'); if (!done) throw new Error('Another Side Chat request is active.');
    setChatBusy(true); setChatStatus(suggest ? 'Sol is suggesting edits…' : 'Codex is answering your question…');
    if (suggest) setCommentsHidden(false);
    try { const answer = await window.editor.sendChat({ projectId }, previewId); if (!gate.current.closing) setChatStatus('Codex Side Chat replied · source unchanged'); return answer; }
    finally { setChatBusy(false); done(); if (suggest && !gate.current.closing) void inbox.current?.refresh(); }
  }
  async function chatSourceMatches(turn: ChatTurn, source: string) {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    return [...new Uint8Array(hash)].map(v => v.toString(16).padStart(2, '0')).join('') === turn.sourceHash;
  }
  async function addChatComment(turn: ChatTurn, commentId?: string) {
    const captured = input(), editor = view.current;
    if (!captured || !editor) throw new Error('Open this conversation’s paper first.');
    const proposed = chatComments(turn);
    if (commentId && !proposed.some(c => c.id === commentId)) throw new Error('This comment is no longer available in the chat.');
    let incoming = newChatComments(turn, captured.review.comments, commentId);
    if ((proposed.length && !incoming.length) || (!proposed.length && captured.review.comments.some(c => c.id === turn.id))) { setStatus('These chat comments are already in the review or History'); return; }
    const done = gate.current.begin('results'); if (!done) throw new Error('Wait for the current operation.');
    try {
      if (incoming.length) {
        const unchanged = await chatSourceMatches(turn, captured.text);
        incoming = incoming.map(c => chatCommentForDraft(c, unchanged));
      }
      else {
        const { from, to, empty } = editor.state.selection.main;
        if (empty || to - from > 100000) throw new Error('Select a source passage, then use Turn into comment to attach this answer as a question.');
        incoming = [captureContext(captured.text, commentSchema.parse({ id: turn.id, category: 'Chat', title: turn.message.slice(0, 200), explanation: turn.reply ?? '', original: captured.text.slice(from, to), replacement: null, from, to, validity: 'current' }))];
      }
      if (input()?.projectId !== captured.projectId || view.current !== editor || editor.state.doc.toString() !== captured.text) throw new Error('The draft changed. Try adding the comment again.');
      appendReview(incoming, true); await flush(); if (!commentId && proposed.length > 1) setHelpChatOpen(false); setStatus(`${incoming.length === 1 ? 'Chat comment' : incoming.length + ' chat comments'} added · Undo available · source unchanged`);
    } finally { done(); }
  }
  async function goChatPassage(turn: ChatTurn, pdf: boolean, commentId: string) {
    const current = input(), editor = view.current, c = chatComments(turn).find(c => c.id === commentId);
    if (!current || !editor || !c) return;
    if (!await chatSourceMatches(turn, current.text) || c.validity !== 'current' || current.text.slice(c.from, c.to) !== c.original || input()?.text !== current.text) { setError('This chat refers to earlier or unconfirmed wording. Add it as a comment and confirm its passage first.'); return; }
    setHelpChatOpen(false); setCompareOpen(false);
    if (pdf) showInPdf(c); else goToSource(c.from, c.to);
  }
  async function savePdfSnapshot(id?: string) {
    if (pdfReview && !id) { setNotice('Choose Changes, Proposed revision or Original in PDF mode to save that snapshot.'); return; }
    const p = projectRef.current, shown = id ?? displayedBuild.current?.id;
    if (!p || !shown) { setNotice('Compile or preview a PDF first.'); return; }
    try { const result = await window.editor.exportPdf(p.id, shown); if (result && projectRef.current?.id === p.id) setStatus('PDF saved · ' + result.path.split(/[\\/]/).pop()); }
    catch (e) { setError(errorText(e)); }
  }
  async function saveChangesSource(artifactId: string) {
    const p = projectRef.current; if (!p) return;
    try { const saved = await window.editor.exportChangesSource(p.id, artifactId); if (saved && projectRef.current?.id === p.id) setStatus('Comparison LaTeX saved · ' + saved.split(/[\\/]/).pop()); }
    catch (e) { if (projectRef.current?.id === p.id) setError(errorText(e)); }
  }
  async function compileAndExportPdf() { setFilesOpen(false); const result = await compile(); if (result?.success) await savePdfSnapshot(result.id); }
  function findInFocusedPane() {
    if (pdfReview) { window.dispatchEvent(new Event('pdf-review-find')); return; }
    // Every viewer stays mounted. Route to the active instance, never to the
    // first search field inside the shared container (which may be hidden).
    if (showPdf && !compareOpen && document.activeElement?.closest('#pdf-surface')) {
      const target = representation === 'changes' ? changesPdfFind.current : representation === 'text' ? textDiffFind.current : ordinaryPdfFind.current;
      target?.find();
    } else openFind();
  }
  commandRef.current = command => { if (command === 'review-model-changed') { window.dispatchEvent(new Event(command)); return; } if (command === 'close-cancelled') { if (!cleanupActive.current) gate.current.cancelClose(); return; } if (closeProjectOpen || contextOpen) return; if (command === 'help-chat') { setHelpChatOpen(value => !value); return; } if (command === 'settings') { setSettingsOpen(true); return; } if (command === 'help') { showHelp(); return; } if (settingsOpen || helpOpen || feedbackOpen) {
      if (command === 'undo' || command === 'redo') menuHistory(command === 'redo', true);
      return;
    }
    if (command === 'navigation-back') { navigationBack(); return; } if (command === 'outline') { if (project && docMode === 'latex') setOutlineOpen(true); return; } if (command === 'show-in-pdf') { if (project && !pdfReview && docMode === 'latex') showInPdf(); return; } if (command === 'focus-comments') { revealComments(true); return; } if (command === 'comments') { toggleComments(); return; } if (command === 'focus-source') { revealSource(true); return; } if (gate.current.locked || (compareOpen && ['undo', 'redo', 'find'].includes(command))) return; if (command === 'toolbar') setToolbarCollapsed(value => !value); if (command === 'close-project') void close(true); if (command === 'open') void open(); if (command === 'save') void save(); if (command === 'compile') void compile(); if (command === 'pdf') togglePdf(); if (command === 'find') findInFocusedPane(); if (command === 'undo' || command === 'redo') menuHistory(command === 'redo'); };
  const locateAction = <button disabled={busy || aiBusy || locked} onClick={() => void open(false, false, false, undefined, true)}>Locate paper…</button>;
  const freshness = !build ? 'No PDF compiled yet' : text !== pdfText ? 'PDF is older than the current source' : dependencyStale ? inputInspection === 'changed' ? 'PDF inputs have changed since compilation' : 'PDF inputs need verification' : build.engine !== engine ? 'PDF uses a different LaTeX engine' : dirty ? 'PDF matches the current unsaved source' : 'PDF matches the current source';

  const wordingControls = active && <WordingChoices comment={active} busy={busy || locked} quickBusy={discussionBusy || effortBusy || attachmentBusy || attachmentPending || (aiBusy && !sectionRun.current?.canDiscuss)} onQuick={() => void discuss('quick-alternative')} onChoose={id => { try { if (patch(active.id, selectWording(active, id), true)) { traceInteraction('use-wording', { projectId: projectRef.current?.id, commentId: active.id, outcome: 'complete' }); setStatus('Wording selected'); } } catch (e) { setError(errorText(e)); } }} />;
  const reviewExports = pdfReviewExports?.projectId === project?.id && pdfReviewExports?.sessionId === pdfSession?.id ? pdfReviewExports : null;
  const reviewPdfLabel = !reviewExports?.proposed ? 'PDF review · preparing snapshots' : (reviewExports.fresh ? 'PDF review · current' : 'PDF review · earlier snapshots') + ' · Changes + ' + (reviewExports.right === 'original' ? 'Original at session start' : 'Proposed revision' + (reviewExports.pending ? ' including tentative suggestions' : ''));
  const filePdfExports = pdfReview ? [
    { label: 'Save Changes PDF…', id: reviewExports?.changes },
    { label: 'Save Proposed revision PDF…', id: reviewExports?.proposed },
    { label: 'Save Original PDF…', id: reviewExports?.original }
  ] : [{ label: 'Save displayed PDF…', id: representation === 'changes' ? changesExport?.id : displayedBuild.current?.success ? displayedBuild.current.id : undefined }];
  const reviewInspector = active && <article className="comment-card"><h1>{active.title}</h1><p className="explanation">{active.explanation}</p>{showHistory && ['dismissed', 'resolved'].includes(active.decision) && <button className="text-button" disabled={busy || locked} onClick={() => returnToPending(active)}>Return to pending</button>}{active.decision === 'dismissed' && active.rejectionReason && <p className="author-rejection-reason">Your reason: {active.rejectionReason} <button className="text-button" onClick={() => setRejectionTarget(active.id)}>Edit</button></p>}
            {active.reassessedAt && <p className="subtle">Earlier comment · passage reviewed again on {new Date(active.reassessedAt).toLocaleDateString()}.</p>}
            {needsAnchorRepair(active) && <div className="stale-notice"><p>{anchorRepairReport && anchorRepairReport.projectId === project?.id && anchorRepairReport.text === text && anchorRepairReport.unresolved.find(c => c.id === active.id)?.reason || 'Select the rewritten passage to review it again, or confirm where the existing suggestion belongs.'}</p><div className="anchor-repair-actions"><button onClick={() => void requestReview(active)} disabled={!reviewSelection || busy || aiBusy || locked || effortBusy || attachmentBusy || attachmentPending} title="Select the rewritten sentence in the source. Codex will reassess the earlier concern against that wording.">Review this passage again</button><button onClick={() => void repairAnchors()} disabled={busy || anchorRepairBusy || locked} title="Repair affected comment anchors together using Sol · High effort · Fast, including during a review. Wording stays unchanged. Undo restores the anchors.">{anchorRepairBusy ? 'Repairing anchors…' : 'Repair anchors'}</button><button onClick={confirmPassage} disabled={busy || locked} title="Select the exact original words in the source, then attach this comment to that selection.">Attach to selected text</button></div></div>}
            {active.replacement === null && (active.validity !== 'current' || active.questionOriginal !== undefined ? <QuestionPassage text={text} comment={active} disabled={busy} onLink={linkQuestion} /> : active.original ? <div className="original-passage"><ReadableArea label="original" resetKey={active.id}><pre aria-label="Quoted passage" tabIndex={0}>{active.original}</pre></ReadableArea></div> : null)}

            {active.replacement !== null && <ProposalPreview key={active.id} text={text} comment={active} open={changesOpen} onOpenChange={setChangesOpen} onEdit={value => patch(active.id, { draft: value })} onUseOriginal={() => { if (patch(active.id, { draft: active.original }, true)) { setStatus('Original copied into proposal'); requestAnimationFrame(() => document.getElementById('replacement')?.focus()); } }} >{wordingControls}</ProposalPreview>}
            {active.replacement === null && wordingControls}
            {notesOpen && <div className="discussion"><h2>Discuss this comment</h2><div className="discussion-shortcuts" role="group" aria-label="Discussion shortcuts">{([
              ['quick', 'Quick explanation', 'Sol · Low effort · the nearby passage and this discussion. Explains your question or this suggestion.'],
              ['alternatives', 'Three alternatives', 'Sol · Medium effort. Propose up to three distinct wordings; choose Use this wording to update only the proposal.'],
              ['reconsider', 'Think again', 'Reconsider with the paper’s model at High effort or your higher selected effort, including enabled references. This may take longer.']
            ] as const).map(([action, label, title]) => <button key={action} title={title} disabled={discussionBusy || effortBusy || attachmentBusy || attachmentPending || (aiBusy && !sectionRun.current?.canDiscuss)} onClick={() => void discuss(action)}>{label}</button>)}</div>{active.messages.map((m, i) => <DiscussionMessage key={i} message={m} comment={active} onUse={proposal => {
              if (proposal.replacement === null) return;
              try { if (patch(active.id, useDiscussionWording(active, proposal.replacement, proposal.packages), true)) {
                traceInteraction('use-wording', { projectId: projectRef.current?.id, commentId: active.id, outcome: 'complete' });
                setStatus('Proposal updated');
                requestAnimationFrame(() => {
                  if (activeRef.current !== active.id) return;
                  // Keep review Undo/shortcuts active until the author chooses a text field.
                  document.querySelector<HTMLElement>('.review-rail')?.focus({ preventScroll: true });
                  document.getElementById('proposal-preview')?.scrollIntoView({ block: 'center' });
                });
              }
            } catch (e) { setError(errorText(e)); }
            }} />)}<label htmlFor="reply">Your reply or note</label><textarea id="reply" maxLength={100000} value={active.replyDraft} onChange={e => patch(active.id, { replyDraft: e.target.value })} placeholder="Ask for an explanation or a different suggestion…" /><button className="primary" disabled={!active.replyDraft.trim() || discussionBusy || effortBusy || attachmentBusy || attachmentPending || (aiBusy && !sectionRun.current?.canDiscuss)} onClick={() => void discuss()}>{discussionBusy ? 'Question in progress…' : sectionRun.current && sectionProgress?.phase !== 'paused' ? 'Ask after this section' : 'Ask Codex'}</button> <button disabled={!active.replyDraft.trim()} onClick={() => patch(active.id, { messages: [...active.messages, { role: 'user', text: active.replyDraft.trim(), createdAt: new Date().toISOString() }], replyDraft: '' })}>Save note</button></div>}
          </article>;
  const comparisonPickerControl = project && <ComparisonPicker key={project.id} projectId={project.id}
    baseline={baseline} session={project.sessionBaseline ?? null} versions={comparisonVersions} busy={comparisonBusy}
    onRefresh={refreshComparison} onSelect={id => selectComparison(projectId => window.editor.selectComparisonVersion(projectId, id))}
    onSession={() => selectComparison(id => window.editor.pinBaseline({ projectId: id, name: 'When opened', text: sessionText }))}
    onChoose={() => keepComparison()} onKeep={keepComparison} onSavedVersion={compareSavedVersion} />;
  const comparisonBaselineControl = !preview && comparisonPickerControl;
  const incomingGuidance = project?.unconfirmedInstructions && <details><summary>Instructions from this folder</summary><p className="review-history-prose">{project.unconfirmedInstructions}</p><button disabled={aiBusy} onClick={() => void saveInstructions(project.unconfirmedInstructions)}>Use these instructions</button></details>;
  const reviewBlocked = busy || aiBusy || locked || comparisonBusy || effortBusy || reviewControlBusy || !reviewControlsReady || folderAccessBusy || !referenceState.projectFolder || attachmentBusy || attachmentPending || guidanceDirty || !text.trim();
  const reviewTooLong = !reviewChanges && (reviewScope === 'selection' && reviewSelection ? reviewSelection.to - reviewSelection.from : text.length) > 120000;
  const sectionReviewProblem = useMemo(() => {
    if (!reviewOpen || reviewScope !== 'document') return '';
    try { reviewSections(text); return ''; } catch (e) { return errorText(e); }
  }, [reviewOpen, reviewScope, text]);

  return <><main className={`app-shell ${classic && project ? 'classic-app' : ''}`} aria-busy={locked} {...(locked ? { inert: '' } : {})}>
    <header className={`app-header unified-toolbar ${toolbarCollapsed ? 'collapsed' : ''}`}>
      {project && <button className="text-button navigation-back" aria-label="Back to previous position" title={`Back to previous position · ${commandKey}+${optionKey}+Left`} disabled={!canGoBack} onClick={navigationBack}>←</button>}
      <div className="brand-mark" title="Modern Editor">M</div><div className="file-name" title={project?.path}><button className="recent-projects-trigger" aria-label="Recent projects" title="Continue another project" onClick={() => setRecentProjectsOpen(true)}><strong>{project ? (displayName ? `${displayName} · ${project.name}` : project.name) : 'Modern Editor'}</strong> ▾</button>{project && <span className={dirty ? 'unsaved' : 'saved'}>{dirty ? 'Unsaved' : ''}</span>}</div>
      {!toolbarCollapsed && <div className="toolbar-actions">{project && !classic && <><button onClick={() => doHistory()} disabled={!canUndo || compareOpen}>Undo</button><button onClick={() => void save()}>Save</button><button aria-haspopup="dialog" aria-expanded={reviewOpen} aria-controls={reviewOpen ? 'review-request' : undefined} onClick={e => toggleReview(e.currentTarget)} disabled={aiBusy || busy || effortBusy || compareOpen} aria-label="Review with Codex">Review</button>{docMode === 'latex' ? <button title={`Compile current draft · ${commandKey}+T or ${commandKey}+B`} aria-keyshortcuts="Meta+T Meta+B Control+T Control+B" onClick={() => void compile()} disabled={busy}>{busy ? 'Working…' : 'Compile'}</button> : completeDocument ? <button onClick={switchToPdf}>Switch to PDF</button> : <button onClick={() => void addPreambleAndCompile()} disabled={busy || aiBusy || effortBusy || !text.trim()} title="Ask Codex for a wrapper, check it once, then add it as one undoable edit">Add preamble…</button>}<ActionMenu label="View ▾" menuLabel="Workspace view"><div><button onClick={() => setOutlineOpen(true)} disabled={docMode !== 'latex'}>Outline…</button><button onClick={navigationBack} disabled={!canGoBack}>Back to previous position</button><button disabled={!completeDocument || busy || aiBusy} aria-pressed={pdfReview} onClick={() => pdfReview ? setPdfReview(false) : startPdfReview()}>PDF mode</button>{project && <button className="classic-toggle" aria-pressed={classic} onClick={() => { captureWorkspace(); stopPendingPdfNavigation(); setCompareOpen(false); setPdfReview(false); setClassic(v => !v); }}>{classic ? 'Workspace view' : 'Classic view'}</button>}{([['auto', 'Automatic'], ['source-comments', 'Source + comments'], ['pdf-comments', 'PDF + comments'], ['three', 'Three panes'], ['writing', 'Source + PDF · writing'], ['stacked', 'PDF below · stacked']] as const).map(([mode, label]) => <button key={mode} aria-pressed={mode === 'writing' ? commentsHidden : layout === mode && !commentsHidden} onClick={() => changeLayout(mode)}>{docMode === 'text' ? label.replaceAll('PDF', 'Text diff') : label}</button>)}<button onClick={() => setPaneSizes([.28, .33, .39])}>Reset pane widths</button></div></ActionMenu></>}
        <ActionMenu><div><strong>Paper</strong><button onClick={() => void window.editor.newPaperWindow().catch(e => setError(errorText(e)))}>New paper window</button>{project && <button onClick={() => setFilesOpen(true)}>Files &amp; history…</button>}{project && <button onClick={() => void close(true)}>Close project</button>}<button onClick={() => setRecentProjectsOpen(true)} disabled={busy || aiBusy}>Recent projects…</button><button onClick={() => void open()} disabled={busy || aiBusy}>Open paper…</button><button onClick={() => void open(false, false, true)} disabled={busy || aiBusy}>New draft</button><button onClick={() => void open(true)} disabled={busy || aiBusy}>New sample</button><button onClick={() => void inspectRecovery()}>Recover source…</button>{project && <><button onClick={() => void exportSource()}>Export source…</button>{project.name.toLowerCase().endsWith('.txt') && completeDocument && <button onClick={() => void exportSource(false, 'tex')}>Export LaTeX copy…</button>}<button onClick={() => void importReview()} disabled={busy || aiBusy}>Import JSON…</button></>}</div>
          {project && <><div><strong>Writing</strong><button disabled={aiBusy || busy} onClick={() => { setFeedbackContextId(undefined); setFeedbackOpen(true); }}>Import outside feedback…</button><button onClick={() => showAttachments()}>Context and reference files…</button><button onClick={() => setGuidanceOpen(true)}>Paper instructions…</button><button onClick={() => setSourcesOpen(true)}>Sources used…</button><button onClick={addAuthorComment} disabled={compareOpen}>Add comment to selection</button><button onClick={openFind} disabled={compareOpen}>Find…</button><button onClick={toggleComparison}>Compare versions…</button><button onClick={() => showWaitingResults()}>Waiting Codex results…</button><button disabled={!contextText} onClick={() => setContextOpen(true)}>Latest Codex context…</button><ReviewModelButton disabled={busy || aiBusy || locked || effortBusy} onClick={() => { setSettingsSection('model'); setSettingsOpen(true); }} /><PaperEffortControl value={effort} disabled={aiBusy || busy || effortBusy} onChange={next => void changeEffort(next)} /><label className="fast-mode-control"><span><input type="checkbox" aria-label="Fast mode" checked={fastMode} disabled={aiBusy || busy || effortBusy} onChange={e => void changeFastMode(e.target.checked)} /> Fast mode</span><InfoHint label="fast speed">Faster responses may use more account allowance. This paper’s speed setting is separate from model and reasoning effort.</InfoHint></label></div>
          <div><strong>Compile &amp; layout</strong>{docMode === 'latex' && <label>LaTeX engine<select aria-label="LaTeX engine" value={engine} disabled={busy} onChange={e => void changeEngine(e.target.value as Engine)}><option value="pdflatex">pdfLaTeX</option><option value="lualatex">LuaLaTeX</option><option value="xelatex">XeLaTeX</option></select></label>}<button onClick={() => void addPreambleAndCompile()} disabled={busy || aiBusy || effortBusy || compareOpen || !text.trim() || completeDocument}>Add preamble…</button><button disabled={busy} title="Remove older cached PDFs. Other papers may need compiling again when reopened; source and saved reading positions are kept." onClick={() => void clearBuilds()}>Clear older builds</button><label><span><input type="checkbox" aria-label="Show comments" checked={!commentsHidden} onChange={toggleComments} /> Show comments</span></label><label>Paper display name<input aria-label="Paper display name" maxLength={80} value={displayName} placeholder={project.name} onChange={e => setDisplayName(e.target.value)} /></label><button onClick={() => setToolbarCollapsed(true)}>Hide toolbar</button></div></>}
          <div><strong>Help &amp; setup</strong>{classic && <button onClick={() => { captureWorkspace(); stopPendingPdfNavigation(); setCompareOpen(false); setClassic(false); }}>Workspace view</button>}<button onClick={() => setSettingsOpen(true)}>Settings and Check setup…</button><button onClick={() => setUsageOpen(true)}>Usage &amp; speed…</button><button onClick={() => showHelp()}>Help and shortcuts…</button></div>
        </ActionMenu></div>}

      <button aria-pressed={helpChatOpen} title={`Codex Side Chat · ${commandKey}+Shift+H`} onClick={() => setHelpChatOpen(v => !v)} aria-label="Codex Side Chat">Side Chat</button>
      <button className="toolbar-toggle" aria-label={toolbarCollapsed ? 'Show toolbar' : 'Hide toolbar'} title={`Show/hide toolbar · ${commandKey}+Shift+M`} onClick={() => setToolbarCollapsed(v => !v)}>{toolbarCollapsed ? 'Show controls ▾' : '⌃'}</button>
    </header>
    {recovery && <section className="source-recovery" aria-label="Source recovery export"><div className="recovery-heading"><strong>Recover source · {recovery.name}</strong><button className="icon" aria-label="Close source recovery" onClick={() => setRecovery(null)}>×</button></div><p>Export creates a new manuscript containing only the selected source text. Comments, decisions, notes and Side Chat stay with the original paper.</p>{recovery.notices.map((item, i) => <p key={i} className="error">{item}</p>)}{recovery.choices.length ? <><label>Source version <select aria-label="Recovery source version" value={recoveryChoice} onChange={e => setRecoveryChoice(Number(e.target.value))}>{recovery.choices.map((choice, i) => <option value={i} key={i}>{choice.label}</option>)}</select></label><textarea readOnly aria-label="Recovered source preview" value={recovery.choices[recoveryChoice]?.text ?? ''} /><button onClick={() => void exportSource(true)}>Export selected source…</button></> : <p>No readable source versions were found. Existing files were preserved.</p>}
      {recovery.reviewOffer && <div><h3>Restore the original paper’s review</h3>
        <p>A verified recovery record contains {recovery.reviewOffer.comments} comments, including {recovery.reviewOffer.applied} applied, and {recovery.reviewOffer.notes} draft notes.
          {recovery.reviewOffer.unsavedDraft ? ' Reopening the paper will also restore its matching unsaved draft.' : ' The review matches the on-disk manuscript.'}</p>
        <p>Restore archives the damaged review and puts the verified comments, decisions and notes back in this paper.</p>
        {project ? <p>Return to Home and inspect this paper to restore its review.</p> : <button onClick={() => void restoreVerifiedReview()}>Restore verified review</button>}
      </div>}</section>}
    {!project ? <section className="welcome"><div className="eyebrow">WRITE. REVIEW. COMPILE.</div><h1>Your source, with a second pair of eyes.</h1><p>Write and review LaTeX or plain text, inspect suggestions, and compare changes beside your draft.</p><div className="welcome-actions"><button onClick={() => setRecentProjectsOpen(true)}>Continue a project…</button><button className="primary" onClick={() => void open()}>Open a LaTeX or text file</button><button onClick={() => void open(false, false, true)}>New blank draft</button><button onClick={() => void open(true)}>Try the working sample</button></div><p className="muted">Your draft and saved comments are stored locally. When you request AI assistance, the relevant text, context and instructions are sent to Codex.</p><p className="muted">By {editorAuthor}. {predecessorCredit}</p>{error && <p role="alert" className="error">{error} {error.includes('Locate paper…') && locateAction}</p>}{notice && <p role="status">{notice}</p>}</section> : <>

      {reviewOpen && <section id="review-request" className="review-request" role="dialog" aria-label="Request Codex review">
        <div className="request-heading"><strong>Review</strong><button className="icon" aria-label="Close review request" onClick={closeReviewForm}>×</button></div>
        <div className="review-request-body">
          <div className="review-presets"><label>Review type<select ref={reviewType} aria-label="Review template" value={reviewPresets.find(p => p.instructions === instructions)?.id ?? 'custom'} title="Choose a template to replace the instructions below" onChange={e => { const preset = reviewPresets.find(p => p.id === e.target.value); if (preset) setInstructions(preset.instructions); }}>
            {reviewPresets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}<option value="custom" disabled>Custom instructions</option>
          </select></label></div>
          <label className="review-instructions">Instructions<textarea aria-label="Instructions for this review" rows={3} maxLength={10000} value={instructions} onChange={e => setInstructions(e.target.value)} /></label>
          <div className="review-target-row">
            <label className="review-scope">Reviewing<select aria-label="Review scope" value={reviewScope} disabled={busy || aiBusy || locked} onChange={e => setReviewScope(e.target.value as typeof reviewScope)}>
              <option value="document">Whole document</option>
              {(reviewSelection || reviewScope === 'selection') && <option value="selection">{reviewSelection ? `Selected text · ${text.slice(reviewSelection.from, reviewSelection.to).trim().split(/\s+/).filter(Boolean).length} words` : 'Selected text · select a passage'}</option>}
              <option value="changes">Changes since…</option>
            </select></label>
            <ReviewControls projectId={project.id} paperModel={project.reviewModel} onModel={reviewModel => {
              if (projectRef.current?.id === project.id) { const next = { ...projectRef.current, reviewModel }; projectRef.current = next; setProject(next); }
            }} effort={effort} fast={fastMode} disabled={busy || aiBusy || chatBusy || anchorRepairBusy || locked || effortBusy} onEffort={next => void changeEffort(next)} onFast={next => void changeFastMode(next)} onBusy={setReviewControlBusy} onReady={setReviewControlsReady} settings={() => { setSettingsSection('model'); setSettingsOpen(true); }} />
          </div>
          {reviewChanges && <div className="review-baseline">Compare with {comparisonPickerControl}<InfoHint label="review changes">Checks revisions since this version, including deletions. Codex can read the rest of the current draft for understanding.</InfoHint></div>}
          <ProjectFolderControl compact enabledReferences={referenceState.roots.filter(root => root.enabled).length} folder={referenceState.projectFolder} disabled={busy || aiBusy || chatBusy || locked || folderAccessBusy} onChange={next => void changeFolderAccess(next)} />
          {(!localEditsOnly || !autoAddComments || reviewMode === 'fresh') && <p className="review-choice-summary" aria-label="Changed review options">{[!localEditsOnly && 'Larger rewrites allowed', !autoAddComments && 'Suggestions held for later', reviewMode === 'fresh' && 'Fresh conversation'].filter(Boolean).join(' · ')}</p>}
          <div id="review-more-options" className="review-more-options" hidden={!reviewOptionsOpen}>
            <div className="review-options">
              <div><label><input disabled={aiBusy} type="checkbox" checked={localEditsOnly} onChange={e => setLocalEditsOnly(e.target.checked)} />Keep edits small</label><InfoHint label="small edits">One small, independent edit per suggestion. Broader concerns become discussion comments. Turn off to allow larger rewrites.</InfoHint></div>
              <div><label><input disabled={aiBusy} type="checkbox" checked={autoAddComments} onChange={e => setAutoAddComments(e.target.checked)} />Show suggestions while reviewing</label><InfoHint label="suggestion delivery">Adds saved comments while Codex keeps working. Edits apply only when you accept them. When off, comments wait in Waiting Codex results.</InfoHint></div>
            </div>
            <details className="request-guidance"><summary>Saved instructions for this paper{guidanceDirty ? ' · unsaved' : ''}</summary><div className="request-guidance-heading"><span>Notation and style preferences</span><InfoHint label="paper instructions">Remembered for reviews and discussions, including fresh conversations. Current saved wording overrides older conversation instructions. Saving alone sends nothing to Codex.</InfoHint></div>{incomingGuidance}<textarea aria-label="Paper instructions" maxLength={10000} value={paperInstructions} onChange={e => setPaperInstructions(e.target.value)} /><button disabled={aiBusy || !guidanceDirty} onClick={() => void saveInstructions()}>Save paper instructions</button></details>
            <ReviewConversationControl key={project.id + reviewConnectionVersion} projectId={project.id} onActiveChange={setReviewHasConversation} onRecoveryChange={setReviewNeedsReconnect} onUnavailableChange={setReviewHistoryUnavailable} onReuse={setInstructions} comments={comments} onWaiting={showWaitingResults} disabled={busy || aiBusy || locked} />
            <div className="review-inspect-actions"><button className="text-button" aria-label="Inspect request" onClick={() => previewContext()}>Inspect request</button><button className="text-button" onClick={() => showHelp('Generate comment JSON')}>Comment JSON format &amp; prompt</button></div>
          </div>
          {reviewScope === 'selection' && !reviewSelection && <p className="review-scope-notice" role="status">Select a passage or choose Whole document.</p>}
          {reviewTooLong && <p className="review-scope-notice" role="status">{reviewScope === 'document' ? sectionReviewProblem || 'This document is too long for one review. Review it section by section, or select a shorter passage.' : 'This selection is too long for one review. Select a shorter passage.'}</p>}
          {savedSections && <div className="request-unsaved"><span>{savedSections.completed} of {savedSections.total} sections reviewed · {savedSections.text === text ? 'Current draft' : 'Earlier saved draft'} from {new Date(savedSections.startedAt).toLocaleString()}. {savedSections.resumeProblem ? savedSections.resumeProblem + ' A fresh review starts the first unfinished section in a new conversation, using the saved draft and instructions.' : 'Resumes the original review conversation with its saved draft and instructions.'}</span><button disabled={aiBusy || busy || locked || effortBusy || attachmentBusy || attachmentPending || guidanceDirty || !reviewControlsReady} onClick={() => void startSections(savedSections)}>{savedSections.resumeProblem ? 'Start fresh review of saved draft' : 'Resume sections on saved draft'}</button></div>}
          {guidanceDirty && <div className="request-unsaved"><span>Save changed paper guidance before starting.</span><button disabled={aiBusy} onClick={() => void saveInstructions()}>Save paper guidance</button></div>}
        </div>
        <div className="request-actions">
          <SplitButton label="Paste material" menuLabel="Add material options" disabled={busy || aiBusy || locked} onClick={() => showAttachments(true, true)} actions={[
            { label: `Attach files${referenceState.roots.some(r => r.enabled) ? ` (${referenceState.roots.filter(r => r.enabled).length})` : ''}…`, disabled: busy || aiBusy || locked, action: () => showAttachments(true) },
            { label: 'Import comment JSON…', title: 'Load prepared comments without calling Codex. Edits apply only when accepted.', disabled: busy || aiBusy || locked, action: () => void importReview() }
          ]} />
          <button className="text-button review-more-trigger" aria-expanded={reviewOptionsOpen} aria-controls="review-more-options" onClick={() => setReviewOptionsOpen(open => !open)}>{reviewOptionsOpen ? 'Fewer options' : 'More options'}</button>
          {reviewNeedsReconnect && reviewMode !== 'fresh' && <p className="review-choice-summary">Reconnect to continue with saved review history. This does not start a review.</p>}
          {reviewHistoryUnavailable && <p className="review-choice-summary" role="status">ME could not read the saved conversation. Start a fresh review to continue. The earlier history is preserved.</p>}
          <div className="review-start">
            {reviewTooLong && reviewScope === 'document' && !sectionReviewProblem && <button disabled={reviewBlocked} onClick={() => void startSections()}>Review section by section</button>}
            <SplitButton label={reviewNeedsReconnect && nextReviewMode !== 'fresh' ? 'Reconnect review' : nextReviewMode === 'fresh' ? 'Start fresh review' : reviewHasConversation ? 'Continue review' : 'Start review'} menuLabel="Other review actions" disabled={reviewNeedsReconnect && nextReviewMode !== 'fresh' ? busy || aiBusy || locked : reviewBlocked || reviewTooLong || (reviewScope === 'selection' && !reviewSelection)} onClick={() => void (reviewNeedsReconnect && nextReviewMode !== 'fresh' ? reconnectReview() : requestReview())} actions={[
              ...(reviewHasConversation ? [{ label: 'Reconnect review', title: 'Start a new Codex session using this paper’s saved review history. Keeps comments and decisions; does not send a request.', disabled: busy || aiBusy || locked, action: () => void reconnectReview() }] : []),
              ...(reviewHasConversation ? [{ label: reviewMode === 'fresh' ? 'Use current conversation' : 'Use a fresh conversation', title: 'Choose the conversation for the next review. Earlier history and saved instructions are kept.', disabled: reviewBlocked, action: () => setReviewMode(reviewMode === 'fresh' ? 'continue' : 'fresh') }] : []),
              ...(reviewScope === 'document' ? [{ label: 'Review section by section', title: sectionReviewProblem || 'Review a fixed draft one section at a time. Pause and Stop remain available.', disabled: reviewBlocked || !!sectionReviewProblem, action: () => void startSections() }] : [])
            ]} />
          </div>
        </div>
      </section>}
      {rejectionTarget && comments.some(c => c.id === rejectionTarget && ['open', 'dismissed'].includes(c.decision)) && <RejectionReason key={rejectionTarget} comment={comments.find(c => c.id === rejectionTarget)!} disabled={busy || locked} close={() => setRejectionTarget(null)} save={reason => saveRejectionReason(rejectionTarget, reason)} remember={reason => {
        const next = [paperInstructions.trimEnd(), reason].filter(Boolean).join('\n\n');
        if (next.length > 10000) { setError('Paper instructions are full. Shorten them before adding this reason.'); return; }
        setPaperInstructions(next); setRejectionTarget(null); setGuidanceOpen(true);
      }} />}
      {guidanceOpen && <div className="workspace-panel-backdrop"><section ref={guidanceDialog} tabIndex={-1} className="workspace-panel guidance-panel" role="dialog" aria-modal="true" aria-label="Paper instructions">
        <div className="recovery-heading"><h2>Paper instructions</h2><button aria-label="Close paper instructions" onClick={() => setGuidanceOpen(false)}>×</button></div>
        <p>For {project.name}. Saved guidance accompanies reviews, section reviews, comment discussions, outside-feedback conversion and paper chat. Editor-only help stays separate.</p>
        <label><input type="checkbox" disabled={aiBusy} checked={localEditsOnly} onChange={e => setLocalEditsOnly(e.target.checked)} /> Smallest local edits only</label>
        <label><input type="checkbox" disabled={aiBusy} checked={preserveVoice} onChange={e => setPreserveVoice(e.target.checked)} /> Keep changes minimal and preserve my voice</label>
        {incomingGuidance}<label>Standing instructions<textarea aria-label="Standing paper instructions" maxLength={10000} value={paperInstructions} onChange={e => setPaperInstructions(e.target.value)} placeholder="Notation, assumptions, things not to change…" /></label>
        <details><summary>Inspect effective guidance</summary><pre>{JSON.stringify(paperGuidance(paperInstructions, { localEditsOnly, preserveVoice }), null, 2)}</pre></details>
        <button className="primary" disabled={aiBusy || !guidanceDirty} onClick={() => void saveInstructions()}>Save paper guidance</button><button onClick={() => { setPaperInstructions(savedInstructions); setLocalEditsOnly(savedPreferences.localEditsOnly); setPreserveVoice(savedPreferences.preserveVoice); }}>Discard unsaved guidance</button>
        <p>{guidanceDirty ? 'Unsaved guidance. Save before requesting a review; existing requests keep their captured instructions.' : 'Saved locally. Saving alone sends nothing to Codex.'}</p>
      </section></div>}
      <div className="references-drawer" hidden={!attachmentsOpen}><div className="recovery-heading"><strong>Local references</strong><div><button onClick={closeAttachments}>{attachmentReturnReview.current ? 'Back to review' : 'Done'}</button><button aria-label="Close local references" onClick={closeAttachments}>×</button></div></div><ReferencePanel key={`references-${project.id}`} pasteRequest={pasteRequest} state={referenceState} projectId={project.id} disabled={busy || aiBusy || chatBusy || locked || folderAccessBusy} onState={setReferenceState} showSources={() => setSourcesOpen(true)} convert={id => { setAttachmentsOpen(false); setFeedbackContextId(id); setFeedbackOpen(true); }} /><ProjectFolderControl folder={referenceState.projectFolder} disabled={busy || aiBusy || chatBusy || locked || folderAccessBusy} onChange={next => void changeFolderAccess(next)} /><details className="reference-excerpts"><summary>Choose exact excerpts (optional)</summary><AttachmentPanel key={project.id} api={{ inventory: () => window.editor.attachmentInventory(project.id), chooseFiles: () => window.editor.chooseAttachments(project.id, false), chooseFolder: () => window.editor.chooseAttachments(project.id, true), preview: selections => window.editor.previewAttachments(project.id, selections), remove: id => window.editor.removeAttachment(project.id, id), clear: () => window.editor.clearAttachments(project.id) }} preview={attachmentPreview} onPreview={setAttachmentPreview} disabled={aiBusy || locked} onBusyChange={setAttachmentBusy} onPendingChange={setAttachmentPending} /></details></div>
      {sourcesOpen && <SourcesUsedPanel projectId={project.id} close={() => setSourcesOpen(false)} />}
      {attachmentPending && !attachmentsOpen && <button className="waiting-alert" onClick={() => showAttachments()}>Selected references need a preview before asking Codex</button>}
      {contextOpen && <div className="workspace-panel-backdrop"><section ref={contextDialog} className="context-preview" role="dialog" aria-modal="true" aria-label="Codex context preview" tabIndex={-1}><div className="recovery-heading"><strong>Codex context</strong><button className="icon" aria-label="Close Codex context" onClick={() => setContextOpen(false)}>×</button></div><p>This shows the request and available context, not the resumed conversation. Codex reads the current draft, saved instructions and relevant history through the listed tools. Review history keeps past requests; Sources used records file reads. Previewing sends nothing. Starting a request sends it, and any text Codex reads, to the configured service.</p><pre tabIndex={0}>{contextText || 'Preview a review or discussion to see its context.'}</pre></section></div>}
      {sectionProgress && (!reviewBusy || commentsHidden || compareOpen) && <div className="section-progress" role="status"><span>{sectionProgress.phase === 'complete' ? 'Section review complete' : `Section review · ${sectionProgress.phase.replaceAll('_', ' ')}`} · {sectionProgress.completed}/{sectionProgress.total} completed · {sectionProgress.label}</span>{sectionRun.current ? <>{['paused', 'pausing', 'discussion_queued', 'discussing'].includes(sectionProgress.phase) ? <button disabled={discussionBusy} title="Continue the remaining sections of the original review snapshot" onClick={() => sectionRun.current?.resume()}>Resume sections</button> : <button disabled={sectionProgress.phase === 'stopping'} onClick={() => sectionRun.current?.pause()}>Pause after section</button>}<button disabled={sectionProgress.phase === 'stopping'} onClick={() => void sectionRun.current?.stop().catch(e => setError(errorText(e)))}>Stop review</button></> : <button className="icon" aria-label="Dismiss section progress" onClick={() => setSectionProgress(null)}>×</button>}</div>}
      {reviewBusy && !sectionProgress && (commentsHidden || compareOpen) && <div className="section-progress" role="status"><span>Codex is preparing comments…</span><button onClick={() => { setCompareOpen(false); revealComments(true); }}>Show comments</button><button onClick={stopReview}>Stop review</button></div>}
      {inboxOpen && <WaitingResults scope={!!waitingScope} onShowAll={() => setWaitingScope(null)} items={waitingScope ? waiting.filter(item => item.kind === 'review' && waitingScope.includes(item.originRequestId ?? item.id)) : waiting} notices={waitingNotices} busy={inboxBusy} onAddAll={() => void inbox.current!.addAllComments(waitingScope ?? undefined)} onHandle={(id, outcome) => void inbox.current!.handle(id, outcome)} onRefresh={() => void inbox.current!.refresh()} onClose={() => setInboxOpen(false)} />}
      {(waiting.length > 0 || waitingNotices.length > 0) && !inboxOpen && <button className="waiting-alert" onClick={() => showWaitingResults()}>{waiting.length} Codex results waiting · Inspect</button>}
      {notice && <div className="notice"><span>{notice}</span>{notice.includes('Locate paper…') && !error.includes('Locate paper…') && locateAction}<button className="icon" aria-label="Dismiss notice" onClick={() => setNotice('')}>×</button></div>}
      {error && <div className="error-bar" role="alert"><span>{error}</span>{error.includes('Locate paper…') && locateAction}{error.includes('Reconnect review') && <button disabled={busy || aiBusy || locked} onClick={() => void reconnectReview()}>Reconnect review</button>}{error.includes('Sign in for ME') && <button onClick={() => setSettingsOpen(true)}>Sign in for ME…</button>}{error.includes('another editor') && <button disabled={busy || aiBusy} onClick={() => void open(false, true)}>Reload disk</button>}<button className="icon" aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
      {buildRetry && <BuildPreparationPanel dismiss={() => setBuildRetry(null)} key={buildRetry.id} preparation={buildRetry.preparation} disabled={busy || aiBusy || locked} stale={text !== buildRetry.source || buildRetry.acceptIds.length > 0 && JSON.stringify(buildRetry.acceptIds.map(id => comments.find(c => c.id === id))) !== buildRetry.comment} prepare={() => buildAssistance() as Promise<BuildInputHelpPreview>} ask={preview => buildAssistance(preview) as Promise<import('../shared/build-input-help.ts').BuildInputHelpResult>} compile={(selectedPaths, limits) => void compile(buildRetry.acceptId, undefined, { selectedPaths, limits, acceptIds: buildRetry.acceptIds })} />}

      <div ref={workspace} className={`workspace layout-${arrangement} ${commentsHidden ? 'comments-hidden' : ''} ${docMode === 'text' ? 'plain-document' : ''}`} data-surface={compactTab} style={{ ...(compareOpen || pdfReview ? { display: 'none' } : {}), '--source-fr': paneSizes[0] * 100 + 'fr', '--review-fr': paneSizes[1] * 100 + 'fr', '--pdf-fr': paneSizes[2] * 100 + 'fr' } as CSSProperties}>
        {classic && <nav className="classic-tools" aria-label="Classic writing controls">
          <button title="Write" aria-pressed={classicSurface === 'source'} onClick={() => setClassicSurface('source')}>Write</button>
          <button title="PDF or text comparison" aria-pressed={classicSurface === 'pdf'} onClick={() => { setClassicSurface('pdf'); setPdfOpen(true); }}>View</button>
          <button title="Review with Codex" disabled={aiBusy || busy} aria-haspopup="dialog" aria-expanded={reviewOpen} aria-controls={reviewOpen ? 'review-request' : undefined} onClick={e => toggleReview(e.currentTarget)}>Review</button>
          <button title="Save source" onClick={() => void save()}>Save</button>
          <button title="Undo" disabled={!canUndo} onClick={() => doHistory()}>Undo</button>
          <button title="Compile current draft" disabled={busy || docMode !== 'latex'} onClick={() => void compile()}>Compile</button>
          <button title="Context and reference files" onClick={() => showAttachments()}>Context</button>
          <button title="Paper instructions" onClick={() => setGuidanceOpen(true)}>Guide</button>
          <button className="classic-comments-toggle" aria-expanded={!commentsHidden} aria-controls="comments-surface" title={commentsHidden ? `Show comments · ${commandKey}+2` : 'Hide comments'} onClick={toggleComments}>Comments</button>
        </nav>}
        {arrangement === 'tabs' && <div className="surface-tabs" role="tablist" aria-label="Paper surface" onKeyDown={e => { if (['ArrowLeft','ArrowRight'].includes(e.key)) { e.preventDefault(); const next = compactTab === 'source' ? 'pdf' : 'source'; switchSurface(next); requestAnimationFrame(() => document.getElementById(`tab-${next}`)?.focus()); } }}>{(['source','pdf'] as const).map(surface => <button key={surface} id={`tab-${surface}`} role="tab" aria-selected={compactTab === surface} aria-controls={`${surface}-surface`} tabIndex={compactTab === surface ? 0 : -1} onClick={() => switchSurface(surface)}>{surface === 'source' ? 'Source' : representation === 'text' ? 'Text diff' : representation === 'changes' ? 'Changes PDF' : 'PDF'}</button>)}</div>}
        <section id="source-surface" className="source-pane" hidden={!showSource} aria-label="Source editor"><div className="pane-heading"><span>{docMode === 'text' ? 'Text source' : 'LaTeX source'}</span><span className="source-pane-tools">{docMode === 'latex' && <button className="text-button" title={`Search headings, slide titles and labels · ${commandKey}+Shift+O`} onClick={() => setOutlineOpen(true)}>Outline</button>}{commentsHidden && <button className="text-button restore-comments" aria-expanded={false} aria-controls="comments-surface" onClick={() => revealComments(true)} title={`Show comments · ${commandKey}+2`}><span aria-hidden="true">{reviewBusy ? '◌ ' : ''}</span>Show comments{pending.length ? ` (${pending.length})` : ''}</button>}{docMode === 'latex' && <button className="text-button" disabled={busy || pdfLocating} title={`Show selection or cursor in PDF · ${commandKey}-click source, or ${commandKey}+Shift+J`} onClick={() => showInPdf()}>{pdfLocating ? 'Locating…' : 'Show in PDF'}</button>}</span></div>{findOpen && <form className="source-search" aria-label="Find in source" onSubmit={e => { e.preventDefault(); find(); }} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setFindOpen(false); view.current?.focus(); } if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); find(true); } }}><input ref={searchInput} aria-label="Find text in source" placeholder="Find exact text…" value={query} onChange={e => { setQuery(e.target.value); setFindNotice(''); }} /><button type="button" aria-label="Previous source match" onClick={() => find(true)}>↑</button><button type="submit" aria-label="Next source match">↓</button><span role="status">{findNotice}</span><button type="button" aria-label="Close source search" className="icon" onClick={() => { setFindOpen(false); view.current?.focus(); }}>×</button></form>}<div ref={host} className="editor-host" /></section>
        {!commentsHidden && <PaneDivider label="Resize paper and comments" extraClass="review-divider" onMove={delta => arrangement === 'pdf-comments' ? resizePane(2, delta, 1) : resizePane(0, delta)} />}
        <aside id="comments-surface" className="review-rail" hidden={commentsHidden} aria-label="Source comments" tabIndex={0} onKeyDown={event => {
          const action = reviewShortcut(event.nativeEvent, event.target);
          if (!action || busy || gate.current.locked) return;
          if (action === 'accept') { if (active?.decision !== 'open' || active.replacement === null || active.validity !== 'current') return; event.preventDefault(); void acceptWithoutCompile(active.id, event.currentTarget); }
          else if (action === 'later') { event.preventDefault(); markLater(); }
          else if (action === 'discuss') { event.preventDefault(); focusDiscussion(); }
          else if (action === 'reject') { if (active?.decision !== 'open') return; event.preventDefault(); finishComment('dismissed'); }
          else if (action === 'dismiss') { if (!active) return; event.preventDefault(); finishComment(active.replacement === null ? 'resolved' : 'dismissed'); }
          else { event.preventDefault(); move(action === 'previous' ? -1 : 1); }
        }}>
          <nav className="review-heading review-nav" aria-label="Comment navigation">
            <span className="pane-title">{reviewBusy ? <ReviewProgress autoAdd={autoAddComments} onAutoAdd={setAutoAddComments} section={sectionProgress} pause={() => sectionRun.current?.pause()} resume={() => sectionRun.current?.resume()} stop={stopReview} /> : showHistory ? 'History' : laterOnly ? 'Later' : 'Comments'}</span>
            <button aria-label="Previous comment" title="Previous comment · Shift+P" aria-keyshortcuts="Shift+P" onClick={() => move(-1)} disabled={!visible.length}>‹</button>
            <span>{inspecting ? 'Applied' : visible.length && visible.some(c => c.id === activeId) ? `${visible.findIndex(c => c.id === activeId) + 1} / ${visible.length}` : 'Complete'}</span>
            <button aria-label="Next comment" title="Next comment · Shift+N" aria-keyshortcuts="Shift+N" onClick={() => move(1)} disabled={!visible.length && !inspecting}>›</button>
            <CommentDetails key={activeId}>
              <button aria-expanded={overviewOpen} onClick={() => setOverviewOpen(v => !v)}>Overview</button>
              <button aria-pressed={laterOnly} onClick={showLater}>Later ({laterCount})</button>
              <button onClick={() => showReviewHistory(!historyRef.current)}>{showHistory ? 'Pending comments' : 'History'}</button>
              <CommentUpdates enabled={autoAddComments} onChange={setAutoAddComments} />
              {active && <><div className="comment-location"><span className="passage-links"><button className="text-button" title="Go to this comment’s passage in the source" onClick={() => { if (['current', 'stale'].includes(active.validity) && active.to > active.from) goToSource(active.from, active.to); else revealSource(true); }}>Source</button>{docMode === 'latex' && <><span aria-hidden="true">·</span><button className="text-button" aria-label="Show comment in PDF" disabled={busy || pdfLocating || active.validity !== 'current'} title="Show this comment’s current passage in the displayed PDF" onClick={() => showInPdf(active)}>PDF</button></>}</span></div><div className="selected-comment-actions">{['open', 'dismissed'].includes(active.decision) && <button className="text-button" onClick={() => setRejectionTarget(active.id)}>{active.rejectionReason ? 'Edit rejection reason…' : 'Rejection reason…'}</button>}{active.decision === 'open' && <button className="text-button" aria-pressed={active.later} onClick={markLater}>{active.later ? 'Return to pending' : 'Later'}</button>}{active.decision === 'open' && active.replacement !== null && <button className="text-button" onClick={() => finishComment('resolved')}>Mark addressed manually</button>}<button className="text-button" disabled={discussionBusy || effortBusy || attachmentBusy || attachmentPending || (aiBusy && !sectionRun.current?.canDiscuss)} title="Ask Codex to reconsider this comment with at least high effort. Your draft stays unchanged." onClick={() => { setNotesOpen(true); void discuss('reconsider'); }}>Think again</button><button className="text-button" onClick={() => previewContext(true)}>Preview request</button><button className="text-button" onClick={() => showAttachments()}>Attach context{referenceState.roots.some(r => r.enabled) ? ` (${referenceState.roots.filter(r => r.enabled).length})` : attachmentPreview ? ` (${attachmentPreview.selections.length})` : '…'}</button></div></>}
              <div className="batch-comment-actions">
                <button disabled={busy || anchorRepairBusy || locked || !comments.some(needsAnchorRepair)} title="Repair affected comments together with Sol · High · Fast, including during a review. Does not edit the source or accept suggestions." onClick={() => void repairAnchors()}>{anchorRepairBusy ? 'Repairing anchors…' : `Repair anchors (${comments.filter(needsAnchorRepair).length})`}</button>
                <BulkAcceptButton text={text} comments={comments} disabled={busy || locked} isText={docMode === 'text'} accept={acceptAll} />
                <button disabled={busy || locked || !pending.some(c => !c.later)} title="Reject pending comments, even with missing passages. Kept in History with discussions; Later is unchanged. One Undo restores the batch." onClick={rejectRemaining}>Reject all remaining ({pending.filter(c => !c.later).length})</button>
              </div>
            </CommentDetails>
            <button className="collapse-comments" aria-label="Collapse comments" aria-expanded={!commentsHidden} aria-controls="comments-surface" title={`Hide comments · Show comments or ${commandKey}+2 brings them back`} onClick={toggleComments}>Hide</button>
          </nav>
          <div className="review-content" ref={reviewScroll} onScroll={e => { if (!commentsHidden) lastReviewTop.current = e.currentTarget.scrollTop; }}>
          {overviewOpen && <CommentOverview comments={comments} activeId={activeId} onChoose={c => inspectComment(c.id)} />}
          {pdfReview ? null : active ? reviewInspector : reviewBusy ? null : <div className="empty-comments"><h2>{laterOnly ? 'No comments for later' : visible.length ? 'Choose a comment' : 'No pending comments'}</h2><p>Request a Codex review or import saved comments to work through suggestions beside the source.</p><button aria-haspopup="dialog" aria-expanded={reviewOpen} aria-controls={reviewOpen ? 'review-request' : undefined} onClick={e => { if (reviewOpen) reviewType.current?.focus(); else toggleReview(e.currentTarget); }} disabled={aiBusy || busy || effortBusy || compareOpen}>Review with Codex</button></div>}
          </div>
          {active && <div className="review-decisions" aria-label="Comment decisions">
            {inspecting && <div className="accepted-inspection" role="status"><strong>Applied · inspect the PDF</strong><button className="primary" onClick={e => { if (e.detail > 1) return; move(1); }}>Next comment →</button></div>}
            <div className="comment-actions" hidden={!!inspecting}>
              {active.replacement === null && <button className="primary" disabled={busy || active.decision !== 'open'} onClick={() => finishComment('resolved')}>Resolve</button>}
              {active.replacement !== null && <SplitButton label="Accept" menuLabel="Accept options" title="Apply and move to the next comment · Shift+A" shortcut="Shift+A Alt+Enter" disabled={busy || active.decision !== 'open' || active.validity !== 'current'} onClick={() => void acceptWithoutCompile(active.id)} actions={[{ label: 'Preview suggestion', disabled: busy || active.decision !== 'open', action: () => void previewSuggestion() }, ...(docMode === 'latex' ? [{ label: 'Accept & compile', disabled: busy || active.decision !== 'open' || active.validity !== 'current', action: () => void compile(active.id) }] : [])]} />}
              <SplitButton label="Reject" menuLabel="Reject options" title="Reject and move on · Shift+R. Kept in History; Undo restores it." shortcut="Shift+R" disabled={busy || active.decision !== 'open'} onClick={() => finishComment('dismissed')} actions={[{ label: 'Reject with reason…', disabled: busy || active.decision !== 'open', action: () => setRejectionTarget(active.id) }, ...rejectionReasons.map(reason => ({ label: reason, disabled: busy || active.decision !== 'open', action: () => saveRejectionReason(active.id, reason) }))]} />
              <button className="review-action" aria-label="Skip" title="Skip · Shift+S while focused on comments" aria-keyshortcuts="Shift+S Alt+ArrowRight" onClick={() => move(1)} disabled={busy}><span>Skip</span><kbd aria-hidden="true">Shift+S</kbd></button>
            </div>
            <div className="decision-secondary" hidden={!!inspecting}><SplitButton label={notesOpen ? 'Hide discussion' : 'Discuss'} menuLabel="Discussion options" expanded={notesOpen} title="Discuss this comment · Shift+D" shortcut="Shift+D" onClick={() => notesOpen ? setNotesOpen(false) : focusDiscussion()} actions={([['quick', 'Quick explanation'], ['alternatives', 'Three alternatives'], ['reconsider', 'Think again']] as const).map(([action, label]) => ({ label, disabled: discussionBusy || effortBusy || attachmentBusy || attachmentPending || (aiBusy && !sectionRun.current?.canDiscuss), action: () => { setNotesOpen(true); void discuss(action); } }))} />{active.replacement !== null && <button className="preview-suggestion" disabled={busy || active.decision !== 'open'} onClick={() => void previewSuggestion()} title="Inspect the proposed draft without applying or saving it">Preview</button>}</div>

          </div>}
        </aside>
        {['three', 'writing'].includes(arrangement) && pdfOpen && <PaneDivider label={commentsHidden ? "Resize source and viewer" : "Resize comments and viewer"} extraClass="pdf-divider" onMove={delta => commentsHidden ? resizePane(0, delta, 2) : resizePane(1, delta)} />}
        <section id="pdf-surface" className="pdf-pane viewer-pane" hidden={!showPdf || compareOpen} aria-label="Document viewer">
          {pdfNavigation && <div className="pdf-navigation" role="status"><span>{pdfNavigation.reason}</span>{pdfNavigation.target && <button disabled={busy || pdfLocating} onClick={() => void navigatePdf(pdfNavigation.target!, true)}>Compile and show</button>}<button className="icon" aria-label="Dismiss PDF navigation" onClick={cancelPdfNavigation}>×</button></div>}
          {representation !== 'changes' && <div className="viewer-controls"><label>View<select aria-label="Viewer format" value={representation} onChange={e => { cancelPdfNavigation(); setRepresentation(e.target.value as 'pdf' | 'text' | 'changes'); }}><option value="text">Text diff</option>{docMode === 'latex' && <><option value="pdf">PDF</option><option value="changes">Changes PDF</option></>}</select></label>
            {representation !== 'pdf' && comparisonBaselineControl}
            <div className="pdf-toolbar-slot" ref={pdfToolbar} hidden={representation !== 'pdf'} /><button className="icon viewer-close" aria-label="Hide viewer" onClick={closePdf}>×</button>
          </div>}
          {preview ? <div className={`preview-banner${!previewCurrent || preview.state === 'unavailable' || previewPdfStatus === 'changed' || previewPdfStatus === 'unavailable' ? ' preview-attention' : ''}`}><strong role="status">{representation === 'pdf' && preview.build ? previewPdfLabel : !previewCurrent ? 'Preview out of date' : preview.state === 'building' ? 'Preparing preview…' : representation === 'pdf' && (!preview.build || preview.state === 'unavailable') ? 'Preview not possible' : 'Preview · not applied'}</strong>
            <button onClick={leavePreview}>Return to draft</button>
            <details className="preview-details" key={representation}><summary aria-label="Preview details">Details</summary><div className="preview-info">
            {(representation !== 'changes' || !previewCurrent || preview.reason) && <p>{!previewCurrent ? 'The source, proposal or engine changed. Refresh before relying on this preview.' : representation === 'pdf' && preview.build && previewPdfStatus !== 'valid' ? previewPdfStatus === 'checking' ? 'Checking the files used by this preview.' : 'Compilation inputs changed or could not be checked. Refresh before relying on this PDF.' : preview.reason ?? (representation === 'text' ? 'Current draft → proposed draft. Your text and comment decision are unchanged.' : 'Tentative draft; the marker shows the nearby typeset region. Your source PDF is kept separately.')}</p>}
            {representation === 'pdf' && !preview.build && <p>The ordinary paper PDF is shown.</p>}{(representation !== 'changes' || !previewCurrent) && <button disabled={busy || !active || active.decision !== 'open'} onClick={() => void previewSuggestion()}>Refresh preview</button>}{representation === 'pdf' && <button onClick={() => setRepresentation('text')}>Show text diff</button>}
            {preview.build && preview.build.diagnostics.length > 0 && <details><summary>Preview build warnings ({preview.build.diagnostics.length})</summary>{preview.build.diagnostics.map((d, i) => <p key={i}>{d.message}</p>)}</details>}
            </div></details>
          </div> : representation === 'text' ? <p className="viewer-caption">{comparisonBase === 'pinned' && baseline ? baseline.name : 'Session start'} → Current draft · {dirty ? 'includes unsaved edits' : 'saved'}</p> : null}
          <ChangesPdfPane onExportReady={setChangesExport} onExport={id => void savePdfSnapshot(id)} onExportSource={id => void saveChangesSource(id)} reasonsKey={comparisonReasonsKey} findHandle={changesPdfFind} key={project.id + ':changes'} input={{ projectId: project.id, before: preview?.source ?? (comparisonBase === 'pinned' && baseline ? baseline.text : sessionText), after: preview?.candidate.text ?? text, name: preview ? 'Current draft' : comparisonBase === 'pinned' && baseline ? baseline.name : 'Session start', engine, proposalId: preview?.commentId, selectedPaths: approvedBuildInputs.current }} visible={showPdf && !compareOpen && representation === 'changes'} disabled={busy || aiBusy || locked} proposalCurrent={!preview || previewCurrent} previewRequest={preview?.requestedAt} events={changeEvents} work={comparisonWork} baselineControl={comparisonBaselineControl} onFormat={format => { cancelPdfNavigation(); setRepresentation(format); }} onClose={closePdf} onSource={goToSource} onText={() => setRepresentation('text')} />
          <TextDiffPane findHandle={textDiffFind} key={project.id} original={preview?.source ?? (comparisonBase === 'pinned' && baseline ? baseline.text : sessionText)} text={preview?.candidate.text ?? text} visible={showPdf && !compareOpen && representation === 'text'} focusKey={preview ? preview.commentId + preview.candidate.signature : active?.id} focusAt={preview?.candidate.from ?? (active?.validity === 'current' ? active.from : undefined)} />
          <PdfPane onSource={point => void showLatexFromPdf(point)} hideState={!!preview} onExport={() => void savePdfSnapshot()} toolbarHost={pdfToolbar} findHandle={ordinaryPdfFind} hideClose visible={showPdf && !compareOpen && representation === 'pdf'} followComments={preview ? false : followComments} onFollowChange={changeFollowing} jump={preview ? (previewPdfCurrent && preview.state === 'ready' ? preview.jump : null) : pdfJump} build={preview?.build ?? (viewCandidate ? candidateBuild : build)} freshness={preview?.build ? previewPdfLabel : viewCandidate ? 'Candidate PDF · not applied' : freshness} position={preview?.build ? previewPosition : viewCandidate ? candidatePosition : pdfPosition} onPositionChange={change => (preview?.build ? setPreviewPosition : viewCandidate ? setCandidatePosition : setPdfPosition)(previous => ({ ...previous, ...change }))} onUserNavigate={stopPendingPdfNavigation} onClose={closePdf} />
        </section>
      </div>
      {outlineOpen && <OutlineDialog text={text} onClose={() => setOutlineOpen(false)} onChoose={chooseOutline} />}
      {sourcePeek && <SourcePeek value={sourcePeek} onClose={() => setSourcePeek(null)} onEdit={sourcePeek.current && sourcePeek.text === text ? () => { const saved = sourcePeek; setSourcePeek(null); goToSource(saved.from, saved.to); } : undefined} />}
      {pdfReview && pdfNavigation && <div className="pdf-navigation" role="status">{pdfNavigation.reason}<button aria-label="Dismiss navigation message" onClick={() => setPdfNavigation(null)}>×</button></div>}
      {pdfSession && <PdfReviewMode onOutline={() => setOutlineOpen(true)} onPdfSource={(point, snapshot) => void showLatexFromPdf(point, snapshot)} key={pdfSession.id} session={pdfSession} projectId={project.id} text={text} comments={comments} engine={engine} selectedPaths={approvedBuildInputs.current} visible={pdfReview} disabled={busy || locked} activeId={activeId} inspector={reviewInspector} work={comparisonWork}
        onSelect={selectPdfReviewComment} onClose={() => setPdfReview(false)} onRestart={() => startPdfReview(true)} onExport={id => void savePdfSnapshot(id)} onExportSource={id => void saveChangesSource(id)} onDecide={decidePdfReview} onRejectReason={id => setRejectionTarget(id)} onDiscuss={focusDiscussion} onUndo={() => doHistory()} canUndo={canUndo} onSource={id => { const c = comments.find(c => c.id === id); if (c) { setPdfReview(false); historyRef.current = c.decision !== 'open'; setShowHistory(historyRef.current); choose(c.id); goToSource(c.from, c.to); } }} onBuilds={setPdfReviewBuilds} onExportReady={setPdfReviewExports} />}
      {compareOpen && <ComparePane plain={docMode === 'text'} projectId={project.id} onSavedVersion={compareSavedVersion} position={comparisonPosition.current} baseline={baseline ?? project.sessionBaseline ?? null} text={text} dirty={dirty} pending={comparisonBusy} onChoose={() => void keepComparison()} onPin={name => void keepComparison(name)} onReturn={returnToSource} />}
      {candidateBuild && <div className="candidate-actions"><span>{acceptanceWarning(candidateBuild)} Source unchanged by this check.</span>{warningAcceptance?.build.id === candidateBuild.id && <button className="primary" disabled={busy || locked || text !== warningAcceptance.source || JSON.stringify(warningAcceptance.ids.map(id => comments.find(c => c.id === id))) !== warningAcceptance.comments} onClick={() => void applyDespiteWarnings()}>Apply despite warnings{warningAcceptance.ids.length > 1 ? ` (${warningAcceptance.ids.length})` : ''}</button>}<button onClick={() => { openWorkspacePdf(!pdfReview && viewCandidate ? 'draft' : 'candidate'); }}>{!pdfReview && viewCandidate ? 'Show source PDF' : 'View candidate PDF'}</button></div>}
      {lastAttempt && (!lastAttempt.success || lastAttempt.diagnostics.length > 0) && <details className="build-diagnostics" open={!lastAttempt.success && !pdfReview}><summary>Build details · {lastAttempt.diagnostics.length} messages</summary><div>{lastAttempt.diagnostics.map((d, i) => <button key={i} onClick={() => { if (d.line && view.current && (!d.file || d.file === project.name)) { const line = view.current.state.doc.line(Math.min(d.line, view.current.state.doc.lines)); goToSource(line.from); } }}>{d.file}{d.line ? `:${d.line} ` : ''}{d.message}</button>)}<details><summary>Recent build output</summary><p>Shows up to the last 30,000 characters of captured output.</p><pre>{lastAttempt.log}</pre></details></div></details>}
      <footer>{reviewOutcome?.projectId === project.id ? <ReviewOutcomeSummary key={reviewOutcome.requestIds.join(',')} {...reviewOutcome} compact comments={comments} revision={waiting} busy={inboxBusy} onWaiting={showWaitingResults} onDismiss={() => setReviewOutcome(null)} /> : <span className="routine-status" role="status" title={status}>{status}</span>}<span>{pending.length} open · {comments.filter(c => c.decision === 'applied').length} applied</span><span className="footer-pdf" title={pdfReview ? reviewPdfLabel : freshness}>{pdfReview ? reviewPdfLabel : representation === 'changes' ? 'Changes PDF' : preview ? '' : viewCandidate ? 'Candidate · not applied' : docMode === 'text' ? 'Text mode' : build && text !== pdfText ? 'PDF out of date' : build && dependencyStale ? 'PDF inputs need verification' : ''}</span>{anchorRepairStatus && <span className="routine-status" role="status" title={anchorRepairStatus}>{anchorRepairStatus}</span>}{anchorRepairBusy && <button onClick={() => void cancelAnchorRepair().catch(e => setError(errorText(e)))}>Stop anchor repair</button>}{preambleBusy ? <button onClick={() => void cancelPreamble()}>Cancel preamble</button> : <>{busy && <button onClick={() => void cancelCompilation()}>Cancel compilation</button>}{aiBusy && !sectionRun.current && <button onClick={() => void cancelCodex().catch(e => setError(errorText(e)))}>Stop {codexTask}</button>}</>}</footer>
    </>}
    {project && filesOpen && <FilesPanel projectId={project.id} close={() => setFilesOpen(false)} history={() => { setFilesOpen(false); toggleComparison(); }} context={() => { setFilesOpen(false); showAttachments(); }}
      pdfLabel={pdfReview ? reviewPdfLabel : representation === 'changes' ? changesExport?.label ?? 'No Changes PDF available yet' : preview ? previewPdfLabel : viewCandidate ? 'Candidate PDF · not applied' : freshness}
      pdfExports={filePdfExports} savePdf={id => { setFilesOpen(false); void savePdfSnapshot(id); }} compilePdf={docMode === 'latex' && !busy ? () => void compileAndExportPdf() : undefined} />}
    {project && <FeedbackPanel key={project.id} projectId={project.id} autoAdd={autoAddComments} onAutoAdd={setAutoAddComments} open={feedbackOpen} contextId={feedbackContextId} text={text} comments={comments} disabled={busy || aiBusy || locked || effortBusy || guidanceDirty} onClose={() => setFeedbackOpen(false)} onPrepare={prepareFeedback} onConvert={convertFeedback} onPause={cancelCodex} onAdopt={adoptFeedback} onInspect={inspectComment} navigationDisabled={locked} onPreview={record => { setContextText(JSON.stringify(feedbackBatchContext(record), null, 2)); setFeedbackOpen(false); setContextOpen(true); }} />}
    {closeProjectOpen && project && <CloseProjectDialog name={project.name} dirty={dirty} saveAndClose={() => close(true, true, true)} close={() => close(true, true)} preview={prepareProjectCleanup} confirm={id => window.editor.confirmProjectCleanup(project.id, id)} cancel={cancelProjectCleanup} done={async () => { await window.editor.cancelProjectCleanup(); window.location.reload(); }} />}
    <PendingChats projectId={project?.id ?? null} status={error} /><HelpChatDrawer folderAccess={referenceState.projectFolder} folderAccessBusy={folderAccessBusy} folderAccessDisabled={aiBusy || chatBusy} onFolderAccess={next => void changeFolderAccess(next)} guidanceKey={JSON.stringify([savedInstructions, savedPreferences])} open={helpChatOpen} projectId={project?.id ?? null} paperName={project?.name ?? ""} blocked={busy || chatBusy || locked || effortBusy} status={chatStatus} close={() => setHelpChatOpen(false)} capture={captureChat} send={sendChat} addedCommentIds={comments.map(c => c.id)} add={addChatComment} go={(turn, pdf, id) => { void goChatPassage(turn, pdf, id).catch(e => setError(errorText(e))); }} context={() => { setHelpChatOpen(false); showAttachments(); }} guidance={() => { setHelpChatOpen(false); setGuidanceOpen(true); }} sources={() => setSourcesOpen(true)} />
    {usageOpen && <UsagePanel close={() => setUsageOpen(false)} disabled={busy || aiBusy || chatBusy || anchorRepairBusy || locked || effortBusy || reviewControlBusy} />}
    {dataCleanupOpen && <DataCleanupPanel list={listDataCleanup} close={async () => { await cancelProjectCleanup(); setDataCleanupOpen(false); }} />}
    {settingsOpen && <SettingsPanel onCleanup={() => { setSettingsOpen(false); setDataCleanupOpen(true); }} onUsage={() => { setSettingsOpen(false); setUsageOpen(true); }} key={project?.id ?? 'application'} initialSection={settingsSection} onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }} disabled={busy || aiBusy || chatBusy || anchorRepairBusy || locked || effortBusy} paper={project ? { id: project.id, name: project.name, settings: { engine, effort, fastMode, localEditsOnly, preserveVoice }, save: savePaperReviewSettings } : undefined} />}
    {helpOpen && <HelpPanel initialQuery={helpQuery} onClose={() => setHelpOpen(false)} />}
    {recentProjectsOpen && <RecentProjects current={project?.path} close={() => setRecentProjectsOpen(false)} open={id => { setRecentProjectsOpen(false); void open(false, false, false, id); }} browse={locate => { setRecentProjectsOpen(false); void open(false, false, false, undefined, locate); }} />}
    {textImportPreview && <TextImportDialog key={textImportPreview.id} preview={textImportPreview} save={encoding => textImport.current!.save(encoding)} cancel={() => textImport.current!.cancel()} />}
  </main>{locked && !closeProjectOpen && !textImportPreview && <div className="work-barrier" role="status">{gate.current.closing ? 'Finishing pending work and saving recovery before closing…' : gate.current.committing ? 'Recording changes…' : 'Opening paper…'}</div>}</>;
}
