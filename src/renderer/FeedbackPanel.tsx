import { CommentUpdates } from './CommentUpdates.tsx';
import { useDialogFocus } from './use-dialog-focus.ts';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Comment } from '../shared/contracts.ts';
import { feedbackDelivery, type FeedbackDelivery, type FeedbackRecord } from '../shared/feedback.ts';
import { FEEDBACK_BYTES, nextFeedbackBatch, type PrepareFeedback } from '../shared/feedback-batches.ts';
import type { ReferenceState } from '../shared/references.ts';
import { ReadableArea } from './ReadableArea.tsx';
import './feedback.css';

type Props = { autoAdd: boolean; onAutoAdd(value: boolean): void; projectId: string; open: boolean; text: string; comments: Comment[]; disabled: boolean; contextId?: string; onClose(): void;
  onPrepare(input: Omit<PrepareFeedback, 'projectId' | 'text'>): Promise<FeedbackRecord>;
  onConvert(record: FeedbackRecord, all: boolean, onBatch: (record: FeedbackRecord) => void): Promise<FeedbackRecord>; onPause(): Promise<void>;
  onAdopt(record: FeedbackRecord, ids: string[], text: string): Promise<void>; onPreview(record: FeedbackRecord): void; onInspect(id: string): void; navigationDisabled: boolean };
const deliveryLabel = { 'in-comments': 'In Comments', rejected: 'Matched a prior rejection', available: 'Available to add' };
function DeliveryDetail({ entry, onInspect, disabled }: { entry: FeedbackDelivery; onInspect(id: string): void; disabled: boolean }) {
  const c = entry.current ?? entry.comment, target = entry.current ?? entry.rejection;
  const decision = c.decision === 'applied' ? 'Applied' : c.decision === 'dismissed' ? 'Rejected' : c.decision === 'resolved' ? 'Addressed' : c.later ? 'Later' : c.replacement === null ? 'Open question' : 'Open edit';
  return <div className="feedback-delivery"><details><summary>{c.title} · {entry.current ? decision : deliveryLabel[entry.status]}</summary>
    <p>{c.explanation}</p><pre>{c.original}</pre><pre>{c.draft ?? c.replacement ?? 'Discussion only; no replacement.'}</pre>
    {entry.current?.rejectionReason && <p>Rejection reason: {entry.current.rejectionReason}</p>}
    {entry.rejection && <div><p>Matching rejection: {entry.rejection.title}</p>
      <pre>{entry.rejection.original}</pre><pre>{entry.rejection.draft ?? entry.rejection.replacement ?? 'Discussion only.'}</pre>
      <p>{entry.rejection.rejectionReason || 'No rejection reason recorded.'}</p></div>}
  </details>
    {target && <button className="text-button" disabled={disabled} onClick={() => onInspect(target.id)}>{target.decision === 'open' ? 'Open in Comments' : 'Open in History'}</button>}
  </div>;
}
export function FeedbackPanel({ autoAdd, onAutoAdd, projectId, open, text, comments, disabled, contextId, onClose, onPrepare, onConvert, onPause, onAdopt, onPreview, onInspect, navigationDisabled }: Props) {
  const [label, setLabel] = useState('Outside feedback'), [raw, setRaw] = useState('');
  const [contexts, setContexts] = useState<ReferenceState['roots']>([]), [context, setContext] = useState(contextId ?? '');
  const [records, setRecords] = useState<FeedbackRecord[]>([]), [active, setActive] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]), [busy, setBusy] = useState(false), [converting, setConverting] = useState(false), [error, setError] = useState(''), [notices, setNotices] = useState<string[]>([]);
  const working = useRef(false), mounted = useRef(true), panel = useRef<HTMLElement>(null);
  useDialogFocus(panel, onClose, { open });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function refresh() {
    const [saved, references] = await Promise.all([window.editor.savedFeedback(projectId), window.editor.referenceState(projectId)]);
    if (mounted.current) { setRecords(saved.items); setNotices(saved.notices); setContexts(references.roots.filter(root => root.kind === 'paste')); }
  }
  useEffect(() => { if (open) {
    setContext(contextId ?? '');
    // An explicit "Turn into comments" starts preparation for that context,
    // rather than leaving the previous report's conversion button in front.
    if (contextId) { setActive(null); setSelected([]); setError(''); }
    void refresh().catch(e => setError(String(e)));
  } }, [open, contextId]);
  const record = records.find(r => r.id === active), delivery = record ? feedbackDelivery(record, text, comments) : [];
  const available = delivery.filter(item => item.status === 'available').map(item => item.comment);
  const inComments = delivery.filter(item => item.status === 'in-comments').length, rejected = delivery.filter(item => item.status === 'rejected').length;
  const pending = record?.plan?.items.filter(item => !item.complete).length ?? 0, bytes = new TextEncoder().encode(raw).length;
  async function act(action: () => Promise<void>) {
    if (working.current || disabled) return;
    working.current = true; setBusy(true); setError('');
    try { await action(); }
    catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : String(e)); }
    finally { working.current = false; if (mounted.current) { setBusy(false); setConverting(false); await refresh().catch(e => setError(String(e))); } }
  }
  function keep(saved: FeedbackRecord) {
    if (!mounted.current) return;
    setRecords(prior => [saved, ...prior.filter(r => r.id !== saved.id)]); setActive(saved.id); setSelected([]);
  }
  function convert(all: boolean) { if (record) void act(async () => { setConverting(true); await onConvert(record, all, saved => { if (mounted.current) setRecords(prior => [saved, ...prior.filter(r => r.id !== saved.id)]); }); }); }
  return <div className="feedback-overlay" hidden={!open}><section ref={panel} tabIndex={-1} className="feedback-panel" role="dialog" aria-modal="true" aria-label="Import outside feedback">
    <div className="recovery-heading"><h2>Outside feedback</h2><button aria-label="Close outside feedback" onClick={onClose}>×</button></div>
    <p>Prepare a numbered Markdown review or JSON comments locally, then convert it with Codex in saved batches. There is no 30-comment total limit. Your manuscript stays unchanged until you accept an imported suggestion.</p>
    <details open={!record}><summary>Prepare a review</summary>
      <label>Review source<select aria-label="Feedback context" value={context} disabled={busy} onChange={e => setContext(e.target.value)}>
        <option value="">Paste feedback</option>{contexts.map(root => <option value={root.id} key={root.id}>{root.name}{root.enabled ? '' : ' · context disabled'}</option>)}
      </select></label>
      {!context && <><label>Source label<input aria-label="Feedback source label" maxLength={200} value={label} onChange={e => setLabel(e.target.value)} disabled={busy} /></label>
        <label>Feedback<textarea aria-label="Outside feedback text" value={raw} disabled={busy} onChange={e => setRaw(e.target.value)} onPaste={e => {
          const pasted = e.clipboardData.getData('text/plain'), field = e.currentTarget;
          const from = field.selectionStart, to = field.selectionEnd;
          // Let Chromium edit a passage with its normal caret and Undo history.
          // Import a whole report in one update and preserve verbatim line endings.
          if (!pasted || ((from !== 0 || to !== field.value.length) && !pasted.includes('\r'))) return;
          e.preventDefault();
          const next = field.value.slice(0, from) + pasted + field.value.slice(to);
          flushSync(() => setRaw(next));
          const caret = from + pasted.replace(/\r\n?/g, '\n').length;
          field.setSelectionRange(caret, caret);
        }} placeholder="1. Location, passage, concern and optional replacement…" /></label>
        <small>{bytes.toLocaleString()} / {FEEDBACK_BYTES.toLocaleString()} bytes</small>
      </>}
      <p>Prepare saves the original text, numbered items, draft snapshot and current saved paper instructions. It sends nothing. Conversion sends each batch and the captured draft to Codex, including when you choose disabled context explicitly.</p>
      <button disabled={disabled || busy || (!context && (!raw.trim() || !label.trim() || bytes > FEEDBACK_BYTES))} onClick={() => void act(async () => keep(await onPrepare(context ? { contextId: context } : { label, feedback: raw })))}>Prepare items</button>
    </details>
    <label>Saved feedback<select aria-label="Saved outside feedback" disabled={busy} value={active ?? ''} onChange={e => { setActive(e.target.value || null); setSelected([]); setError(''); }}><option value="">Choose saved feedback…</option>{records.map(r => <option key={r.id} value={r.id}>{r.label} · {new Date(r.createdAt).toLocaleString()} · {r.status}</option>)}</select></label>
    {notices.map((n,i) => <p key={i}>{n}</p>)}
    {record && <>
      {record.plan && <><p role="status">{record.plan.items.length - pending} / {record.plan.items.length} review items converted · {record.comments.length} comments saved · {pending} pending</p>
        <CommentUpdates enabled={autoAdd} onChange={onAutoAdd} />
        <div className="feedback-actions">
          <button className="primary" disabled={disabled || busy || !pending} onClick={() => convert(true)}>Convert remaining with Codex</button>
          <button disabled={disabled || busy || !pending} onClick={() => convert(false)}>Next batch ({nextFeedbackBatch(record).length})</button>
          <button disabled={busy || !pending} onClick={() => onPreview(record)}>Preview next request</button>
          {converting && <button onClick={() => void onPause().catch(e => setError(String(e)))}>Pause conversion</button>}
        </div>
        {converting && <p role="status">Converting… Each completed batch is saved. Pause stops the current request; earlier batches remain available.</p>}
        <details><summary>Review items and coverage</summary><ol className="feedback-items">{record.plan.items.map(item => <li key={item.id}><details><summary>Item {item.number} · {item.complete ? item.commentIds.length + ' comment(s) saved' : 'pending'}</summary><pre>{item.text}</pre>{delivery.filter(entry => item.commentIds.includes(entry.comment.id)).map(entry => <DeliveryDetail key={entry.comment.id} entry={entry} onInspect={onInspect} disabled={navigationDisabled} />)}</details></li>)}</ol></details>
      </>}
      <details><summary>Original feedback · {record.label}</summary><ReadableArea label="saved feedback" resetKey={record.id}><pre>{record.feedback}</pre></ReadableArea></details>
      {!record.plan && record.status !== 'complete' && <button disabled={busy || disabled} onClick={() => { setContext(''); setLabel(record.label); setRaw(record.feedback); setActive(null); }}>Prepare this older feedback again</button>}
      {record.error && <p className="stale-notice">{record.error}</p>}
      {record.source !== text && <p className="stale-notice">The draft has changed. Resuming uses the captured draft and saved guidance. Imported quotations require confirmation in the current source before applying replacements.</p>}
      {record.comments.length > 0 && <><p role="status">{inComments} in Comments · {rejected} matched a prior rejection · {available.length} available to add</p>
        {!record.plan && <details><summary>Saved comments and outcomes</summary>{delivery.map(entry => <DeliveryDetail key={entry.comment.id} entry={entry} onInspect={onInspect} disabled={navigationDisabled} />)}</details>}
        <div className="feedback-actions"><button disabled={busy || disabled || !available.length} onClick={() => setSelected(available.map(c => c.id))}>Select all available ({available.length})</button>
          <button className="primary" disabled={disabled || busy || !selected.some(id => available.some(c => c.id === id))} onClick={() => void act(async () => { await onAdopt(record, selected, text); setSelected([]); })}>Add selected comments</button></div>
        {available.map(c => <article className="feedback-comment" key={c.id}><label><input type="checkbox" disabled={busy} checked={selected.includes(c.id)} onChange={e => setSelected(ids => e.target.checked ? [...ids,c.id] : ids.filter(id => id !== c.id))} /> {c.title}</label><p>{c.explanation}</p><small>{c.validity === 'current' ? 'Located in this draft' : c.original ? 'Needs source confirmation · ' + c.validity : 'Discussion · no local quotation'}</small>{c.original && <details><summary>Original and suggestion</summary><pre>{c.original}</pre><pre>{c.replacement ?? 'Discussion only; no replacement.'}</pre></details>}</article>)}
      </>}
    </>}
    {error && <p role="alert" className="error">{error}</p>}
  </section></div>;
}
