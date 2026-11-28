import { draftScope } from './context-documents.ts';
import type { Comment } from './contracts.ts';
import { documentGuidance } from './document-mode.ts';
import { defaultEditPreferences, type EditPreferences } from './paper-guidance.ts';
import type { ReviewRequest, ReplyRequest } from './contracts.ts';
import type { attachmentPromptContext } from './attachments.ts';
type References = ReturnType<typeof attachmentPromptContext>;

export const deeperQuestion = 'Reconsider this comment carefully. Check its reasoning and assumptions rather than defending your earlier answer. Distinguish an established error from a concern, and withdraw or narrow the suggestion if it is unwarranted. Offer a better edit only when justified. Do not claim formal verification.';
export const quickQuestion = 'Explain this suggestion briefly: what changes, and why does it matter? Do not propose a new edit.';
export const alternativesQuestion = 'Suggest up to three genuinely different alternatives for this passage, with a short tradeoff for each. Preserve the notation, intended meaning and my voice. Do not invent differences just to reach three. Do not select or apply one.';
export const quickAlternativeQuestion = 'Offer one useful alternative wording for this exact passage. Keep the edit minimal, preserve the meaning and notation, and give one short reason. Do not repeat the current proposal or existing options. If no defensible alternative is needed, say so and return no options. Do not select or apply it.';
// The renderer preview and the service use these same bounded payload builders.
export function reviewContext(request: ReviewRequest, _paperInstructions = '', references?: References, _preferences: EditPreferences = defaultEditPreferences(), _previousComments: readonly Comment[] = []) {
  return { task: request.reassessCommentId ? 'Read original-concern and the selected passage of current-draft. Reassess that concern against the current wording. Return one fresh local suggestion quoting the selection exactly if an edit is warranted, or an empty comments array if the concern has been addressed. Use the final answer.' : 'Read paper-instructions and relevant review-decisions, then review current-draft within scope for the author’s request. Consult other available files and review_history when needed. Publish the first useful comment or small batch immediately, then continue; never wait to collect five comments or finish the document. There is no comment quota. Do not repeat delivered comments in the final result. If publish_comments is unavailable, return the comments in the final result.' + (request.changesSince ? ' Read review-changes first. Review those revisions and their consequences; historical deletions are included. This is not a whole-paper review. Propose replacements only within its listed current context ranges; wider concerns are questions without replacements.' : ''),
    authorInstructions: request.instructions, scope: draftScope(request.text, request.from, request.to), format: documentGuidance(request.text),
    conversation: { mode: request.conversationMode ?? 'continue' },
    ...(request.changesSince ? { changesSince: { fileId: 'review-changes', sourceHash: request.changesSince } } : {}),
    ...(references ? { selectedContext: 'selected-context' } : {}) };
}
// All offsets in a Quick request refer to the excerpt the reader actually has.
export function quickPassage({ text, comment }: ReplyRequest) {
  const quote = comment.decision === 'applied' ? comment.appliedText ?? comment.replacement ?? comment.original : comment.original;
  if (!quote || comment.validity !== 'current' || text.slice(comment.from, comment.to) !== quote) {
    return { text: comment.original, from: 0, to: comment.original.length, current: false };
  }
  const start = Math.max(0, comment.from - 600), end = Math.min(text.length, comment.to + 600);
  return { text: text.slice(start, end), from: comment.from - start, to: comment.to - start, current: true };
}
export function replyContext(request: ReplyRequest, _paperInstructions = '', references?: References, _preferences: EditPreferences = defaultEditPreferences()) {
  const c = request.comment, quickAlternative = request.action === 'quick-alternative', quick = request.action === 'quick' || quickAlternative;
  const nearby = quick ? quickPassage(request) : undefined;
  const actionTask = quickAlternative ? ' Return at most ONE alternative in alternatives, with a short label, reason, COMPLETE replacement for original, and required packages. The top-level replacement must be null and packages []. Use only the supplied passage and this comment’s discussion; no reference lookup. Do not repeat currentProposal or existingWordings. Do not select an option. If context is insufficient, explain briefly and return alternatives:[]. With no anchored original, return no options.' : quick ? ' This is a quick explanation using only this passage and its discussion. Return replacement:null and packages:[] even if asked for an edit. State when the supplied context is insufficient; a full discussion can consult enabled references.' : request.action === 'alternatives' ? ' Return up to three distinct options in alternatives, with a short label, tradeoff in reason, COMPLETE replacement for original, and required packages. The top-level replacement must be null and packages []. Do not select an option. Fewer than three is fine when further options would distort meaning. With no anchored original, explain the missing passage and return an empty alternatives array.' : '';
  return { format: documentGuidance(request.text), task: 'Discuss this review comment with the author. Return a concise reply. replacement must replace the ENTIRE original, retaining unchanged words and LaTeX; never return just the changed word or fragment. Only propose a new edit when warranted; otherwise null. If earlierQuestionWording is present, the author linked that question to the current original. For complete LaTeX documents, packages lists only necessary packages; for text or fragments it must be [].' + (quick ? '' : ' Read paper-instructions; consult comment-discussion, review-decisions, current-draft and review_history as needed.') + actionTask,
    scope: nearby ? { fileId: 'nearby-passage', from: nearby.from, to: nearby.to, current: nearby.current, instructions: nearby.current ? 'Offsets refer to the selected wording within nearby-passage.' : 'Only the earlier quotation is available. Its current placement is unconfirmed.' } : draftScope(request.text, c.from, c.to), contextFiles: quick ? ['nearby-passage', 'comment-discussion'] : ['paper-instructions', 'comment-discussion', 'review-decisions'], ...(!quick && references ? { selectedContext: 'selected-context' } : {}),
    original: c.original, ...(c.questionOriginal === undefined ? {} : { earlierQuestionWording: c.questionOriginal }), explanation: c.explanation, existingWordings: (c.alternatives ?? []).filter(a => (a.original ?? c.original) === c.original).slice(-5).map(a => (a.draft ?? a.replacement).slice(0, 4000)), currentProposal: c.draft ?? c.replacement, authorReply: request.message,
    ...(quick ? { reading: 'Read nearby-passage and comment-discussion as needed.' } : {}) };
}
