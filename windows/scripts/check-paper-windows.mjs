// Exercise the production renderer, IPC, persistence and TeX compiler with two disposable papers.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { createBuildRecord } from '../src/main/build-records.ts';
import { build } from 'esbuild';
import { editorWindowProbe } from './editor-window-probe.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
assert(process.argv[2] === '--playwright-package' && process.argv.length === 4);
const { _electron } = createRequire(path.resolve(process.argv[3]))('playwright');
const root = await fs.mkdtemp(path.join(repo, '.test-runs', 'paper-windows-'));
const copy = path.join(root, 'desktop'), evidence = process.env.ME_TEST_EVIDENCE || path.join(root, 'evidence');
await fs.mkdir(copy); await fs.mkdir(evidence, { recursive: true });
await fs.cp(path.join(repo, 'dist'), path.join(copy, 'dist'), { recursive: true });
await fs.symlink(path.join(repo, 'node_modules'), path.join(copy, 'node_modules'));
await fs.writeFile(path.join(copy, 'package.json'), JSON.stringify({ name: 'paper-window-test', version: '1.0.0', main: 'dist/main.cjs' }));
const sourceA = 'The revised proof are short.\nA second sentence.';
const sourceB = String.raw`\documentclass{beamer}
\begin{document}
\section{Preferences}\label{sec:prefs}
\begin{frame}{Preferences}
See \ref{sec:prefs}.
\end{frame}
\section{Choice}\label{sec:choice}
\begin{frame}{Choice}
One choice.
\end{frame}
\end{document}
`;
const folderA = path.join(root, 'first'), folderB = path.join(root, 'second');
await fs.mkdir(path.join(folderA, '.modern-editor'), { recursive: true }); await fs.mkdir(folderB);
const a = path.join(folderA, 'paper.txt'), b = path.join(folderB, 'slides.tex'), alias = path.join(root, 'alias.tex');
await fs.writeFile(a, sourceA); await fs.writeFile(b, sourceB); await fs.symlink(b, alias);
const hash = x => createHash('sha256').update(x).digest('hex');
const proposal = { title: 'Check agreement', original: 'The proof were short.', replacement: 'The proof was short.', explanation: 'Check the verb against the subject.', packages: [], before: '', after: '' };
await fs.writeFile(path.join(folderA, '.modern-editor/review.json'), JSON.stringify({ schemaVersion: 1, rootFile: 'paper.txt', sourceHash: hash(sourceA),
  activeId: 'old-comment', updatedAt: new Date().toISOString(), comments: [{ ...proposal, id: 'old-comment', from: 0, to: 0, validity: 'stale', decision: 'open', messages: [] }] }));
const inject = `
globalThis.paperProbes ??= new Map();
dialog.showOpenDialog = async() => ({ canceled:false, filePaths:[globalThis.nextPaper] });
handlers.set('setup:models', () => ['gpt-6.2-astra','gpt-6.2-sol'].map(id => ({id,name:id,isDefault:id.endsWith('sol'),efforts:['medium','high','xhigh'],fast:true,images:true,hidden:false,upgrade:null})));
const probe = {active:null, turns:[], id:()=>projects.current?.id, file:()=>projects.current?.path, comments:()=>projects.current?.review.comments, rejectClose:false, build:null};
globalThis.paperProbes.set(window.id, probe);
const nativeFocus=window.focus.bind(window);probe.focusCount=0;window.focus=()=>{probe.focusCount++;nativeFocus();};
const realCompile = compiler.compile.bind(compiler);
compiler.compile = async (...args) => { const result = await realCompile(...args); probe.build = result; return result; };
const finish = handlers.get('window:close-ready');
handlers.set('window:close-ready', (...args) => { if(probe.rejectClose) throw Error('Synthetic recovery save failure'); return finish(...args); });
codex.client.run = async (prompt,schema,progress,effort,fast,reader,options) => {
  const task=JSON.parse(prompt);
  await options?.conversation?.onThread('synthetic-'+projects.current.name);
  const docs = {};
  for (const id of ['current-draft',...(task.task.includes('original-concern')?['original-concern']:[])]) docs[id] = await reader.call('references_read',{fileId:id});
  const turn = {model:options.model, task, docs}; probe.turns.push(turn);
  try { return await new Promise((ok, fail) => { probe.active={ok,fail}; progress('Review in progress'); }); }
  finally {probe.active=null; await reader?.cancel();}
};
codex.client.cancel = async()=> { probe.active?.fail(Error('Review cancelled.')); };
`;
await build({ entryPoints:[path.join(repo, 'src/main/index.ts')], outfile:path.join(copy,'dist/main.cjs'), bundle:true, platform:'node', format:'cjs', target:'node22', external:['electron'], plugins:[editorWindowProbe(inject)] });
const accessor = (await build({ stdin:{contents:`import {EditorView} from '@codemirror/view';
const view=()=>EditorView.findFromDOM(document.querySelector('.source-pane .cm-content'));
window.testSource=()=>view().state.doc.toString();
window.testSelect=(phrase,caret=false)=>{const v=view(), p=v.state.doc.toString().indexOf(phrase); if(p<0)throw Error('Missing text '+phrase); v.focus();v.dispatch({selection:caret?{anchor:p+1}:{anchor:p,head:p+phrase.length},scrollIntoView:true});};
window.testAppend=(text)=>{const v=view();v.dispatch({changes:{from:v.state.doc.length,insert:text}});};
window.testCoords=phrase=>{const v=view();const loc=v.coordsAtPos(v.state.doc.toString().indexOf(phrase)+1);return {x:loc.left+1,y:(loc.top+loc.bottom)/2};};`,resolveDir:repo},bundle:true,write:false,format:'iife',platform:'browser'})).outputFiles[0].text;
let app;
const results = { checks: [], errors: [], syntheticModel:true, realTeX:true };
const check = value => { results.checks.push(value); console.log(value); };
const button = (page, name) => page.getByRole('button', { name,exact:true }).first();
const poll = async (test, name) => { const start=Date.now(); while(Date.now()-start<25000) { if(await test()) return; await new Promise(r=>setTimeout(r,90)); } throw Error('Timed out waiting for '+name); };
const pick = async (file,page) => { await app.evaluate((_,value)=>{globalThis.nextPaper=value;},file); return page.evaluate(()=>window.editor.openProject()); };
const prep = async page => { page.on('pageerror', e=>results.errors.push(String(e))); page.setDefaultTimeout(11000); await page.locator('.source-pane .cm-content').waitFor(); await page.evaluate(accessor); };
const getProbe = (file,field) => app.evaluate((_,[file,field])=>{const p=[...globalThis.paperProbes.values()].reverse().find(p=>p.file()===file);if(!p)return null;return field==='active'?!!p.active:typeof p[field]==='function'?p[field]():p[field];},[file,field]);
const reply = (file,comments) => app.evaluate((_,[file,comments])=>[...globalThis.paperProbes.values()].reverse().find(p=>p.active&&p.file()===file).active.ok({comments}),[file,comments]);
const openNew = async (page,file) => { const next=app.waitForEvent('window'); await pick(file,page); const win=await next; await prep(win); return win; };
const start = async (page,model,sections=false) => {
  await button(page,'Review with Codex').click();
  if(model){await page.getByLabel('Model, effort and speed').click(); await page.getByLabel('Review model',{exact:true}).selectOption(model);}
  if(sections){await page.getByRole('button',{name:'Other review actions'}).click(); await page.getByText('Review section by section',{exact:true}).last().click();}
  else await page.getByRole('button',{name:/^(Start review|Continue review)$/}).first().click();
};
const closeWindow = async (page,file) => {
  const closed=page.waitForEvent('close');
  await app.evaluate(({BrowserWindow},file)=>{const [id]=[...globalThis.paperProbes].reverse().find(([,p])=>p.file()===file);BrowserWindow.fromId(id).close();},file);
  await closed;
};
const bytes = (page,id) => page.evaluate(async id=>Array.from(await window.editor.getPdf(id)),id);
try {
  app=await _electron.launch({executablePath:createRequire(path.join(repo,'package.json'))('electron'),args:[copy],cwd:repo,env:{...process.env,MODERN_EDITOR_RUNTIME_DIR:path.join(root,'runtime')},chromiumSandbox:true,timeout:30000});
  const A=await app.firstWindow(); A.setDefaultTimeout(11000);
  await app.evaluate((_,file)=>{globalThis.nextPaper=file;},a);
  await button(A,'Open a LaTeX or text file').click(); await prep(A);
  const opened=app.waitForEvent('window');
  await button(A,'Actions ▾').click(); await button(A,'New paper window').click();
  const B=await opened; B.setDefaultTimeout(11000);
  await app.evaluate((_,file)=>{globalThis.nextPaper=file;},b); await button(B,'Open a LaTeX or text file').click(); await prep(B);
  assert.equal(await A.evaluate(()=>window.testSource()),sourceA); assert.equal(await B.evaluate(()=>window.testSource()),sourceB);
  const help = { projectId: null, message: 'How do I save?', editorState: { pdf: 'none', unsaved: false, error: '', compilation: '' } };
  const previews = await Promise.all([A, B].map(page => page.evaluate(input => window.editor.previewChat(input), help)));
  assert(previews.every(preview => preview.id));
  await A.evaluate(() => window.editor.clearChat({ projectId: null }));
  await B.evaluate(() => window.editor.clearChat({ projectId: null }));
  check('Editor Help can be previewed in both windows and releases ownership after a completed edit.');
  const sameName = path.join(folderB, path.basename(a)); await fs.writeFile(sameName, 'A different synthetic paper.');
  const C = await openNew(A, sameName);
  const title = file => app.evaluate(({BrowserWindow}, name) => {
    const [id] = [...globalThis.paperProbes].find(([, probe]) => probe.file() === name);
    return BrowserWindow.fromId(id).getTitle();
  }, file);
  assert.equal(await title(a), 'paper.txt — first — Modern Codex Editor');
  assert.equal(await title(sameName), 'paper.txt — second — Modern Codex Editor');
  if (process.platform === 'darwin') assert(await app.evaluate(({Menu}) => Menu.getApplicationMenu().items.some(item => item.role?.toLowerCase() === 'windowmenu')));
  await closeWindow(C, sameName);
  assert.equal(await title(a), 'paper.txt — Modern Codex Editor');
  check('Same-name papers identify their folders in native titles. Closing the duplicate restores the short title. macOS has its native Window menu.');
  const focusedBefore=await getProbe(b,'focusCount');await pick(alias,A); assert.equal(app.windows().length,2);
  assert.ok((await getProbe(b,'focusCount'))>focusedBefore);
  check('Two open papers own separate windows. Opening a file again by an alias focuses its existing window.');
  await button(B,'Compile').click();
  await poll(()=>getProbe(b,'build'),'slide compilation');
  const built=await getProbe(b,'build');assert.ok(built.success,JSON.stringify(built.diagnostics));const pdf=hash(Buffer.from(await bytes(B,built.id)));
  check('Real Beamer deck compiled and its PDF was read through the viewer bridge.');
  await B.evaluate(()=>window.testSelect('sec:prefs}.',true));await B.getByRole('status').filter({hasText:'Preferences · line'}).waitFor();
  await B.keyboard.press('Escape');
  await B.evaluate(()=>window.testSelect('One choice.',true));
  const xy=await B.evaluate(()=>window.testCoords('sec:prefs}.'));await B.mouse.move(xy.x,xy.y);
  await B.locator('.latex-reference-preview').filter({hasText:'Preferences'}).waitFor();
  await B.screenshot({path:path.join(evidence,'reference-preview.png')});
  await B.mouse.move(20,25);await B.evaluate(()=>window.testSelect('One choice.'));
  await B.keyboard.type('See \\ref{sec:ch',{delay:30});
  await B.getByRole('option',{name:/sec:choice/}).waitFor();
  // CodeMirror ignores acceptance keys during its initial 75 ms interaction guard.
  await new Promise(r=>setTimeout(r,120)); await B.keyboard.press('Enter');
  assert.match(await B.evaluate(()=>window.testSource()),/See \\ref\{sec:choice\}\n/);
  check('Keyboard and hover show the labeled heading. Typing a partial ref completes the known label and closes its brace.');
  await start(B,'gpt-6.2-astra');await poll(()=>getProbe(b,'active'),'held review B');
  await A.evaluate(()=>window.testSelect('The revised proof are short.'));
  await button(A,'Review this passage again').click();await poll(()=>getProbe(a,'active'),'reassessment A');
  const t=(await getProbe(a,'turns')).at(-1);
  assert.match(JSON.stringify(t.docs['original-concern']),/Check the verb/);assert.match(JSON.stringify(t.docs['current-draft']),/The revised proof/);
  assert.equal((await getProbe(b,'turns')).at(-1).model,'gpt-6.2-astra');
  const expired=await createBuildRecord(path.join(root,'runtime','builds'),randomUUID(),a,sourceA);
  await expired.close();
  assert.equal((await A.evaluate(()=>window.editor.clearOldBuilds([]))).removed,1);
  await assert.rejects(fs.stat(expired.output.path),{code:'ENOENT'});
  await assert.rejects(bytes(A,built.id),/no longer available/);
  const cleanupError=await A.evaluate(async()=>{try{await window.editor.reserveCleanup();return '';}catch(e){return String(e);}});
  assert.match(cleanupError,/other paper window/);
  assert.ok(await getProbe(a,'active'));assert.ok(await getProbe(b,'active')); assert.equal(hash(Buffer.from(await bytes(B,built.id))),pdf);
  check('A cleared its own old builds while both reviews ran. Bulk editing-data cleanup was refused. B’s PDF remained byte-identical.');
  await reply(a,[{...proposal,original:'The revised proof are short.',replacement:'The revised proof is short.',title:'Use a singular verb'}]);
  await button(A,'Accept').click(); await poll(async()=> (await getProbe(a,'comments'))?.some(c=>c.id==='old-comment'&&c.decision==='resolved'&&c.reassessedAt),'old concern in History');
  await A.waitForFunction(()=>window.testSource().includes('proof is short'));await button(A,'Undo').click();
  await A.waitForFunction(()=>window.testSource().includes('proof are short'));
  check('Reassessment read the selected wording and original concern, archived the old comment and supplied a fresh edit with Accept and Undo.');
  await start(A,'gpt-6.2-sol');await poll(()=>getProbe(a,'active'),'held ordinary review A');assert.equal((await getProbe(a,'turns')).at(-1).model,'gpt-6.2-sol');
  await A.getByLabel('Review progress and controls',{exact:true}).click();await button(A,'Stop review').click();
  await poll(async()=>!await getProbe(a,'active'),'A stopped');assert.ok(await getProbe(b,'active'));
  await start(A,null);await poll(()=>getProbe(a,'active'),'A restarted');
  await closeWindow(A,a);
  assert.ok(await getProbe(b,'active'));assert.equal(hash(Buffer.from(await bytes(B,built.id))),pdf);
  await reply(b,[]);await poll(async()=>!await getProbe(b,'active'),'B completion');
  check('Stop and closing A each cancelled only A. B finished with its own Astra override and its original PDF bytes.');
  const A2=await openNew(B,a);assert.ok((await getProbe(a,'comments')).some(c=>c.id==='old-comment'&&c.reassessedAt));
  await start(B,null,true); await poll(()=>getProbe(b,'active'),'first section'); await reply(b,[]);
  await poll(async()=>await getProbe(b,'active')&&(await getProbe(b,'turns')).length===3,'second section');
  const recorded=(await getProbe(b,'turns')).at(-1);await B.evaluate(()=>window.testAppend('\n% newer unsaved draft'));
  await closeWindow(B,b);
  const B2=await openNew(A2,b);assert.match(await B2.evaluate(()=>window.testSource()),/newer unsaved draft/);
  await button(B2,'Review with Codex').click();
  await B2.getByText(/1 of 2 sections reviewed.*Earlier saved draft/).waitFor();await B2.screenshot({path:path.join(evidence,'resume-sections.png')});
  await button(B2,'Resume sections on saved draft').click();await poll(()=>getProbe(b,'active'),'resumed section');
  const resumed=(await getProbe(b,'turns')).at(-1);assert.deepEqual(resumed.task.scope,recorded.task.scope);
  assert.deepEqual(resumed.docs['current-draft'],recorded.docs['current-draft']);assert.equal(resumed.model,'gpt-6.2-astra'); await reply(b,[]);
  await poll(async()=>!await B2.evaluate(async id=>window.editor.savedSectionReview(id),await getProbe(b,'id')),'completed checkpoint');
  check('A stopped section run survived closing and reopening. Resume identified the earlier draft, skipped the finished section and used the original snapshot and paper model.');
  await app.evaluate(({app},file)=>{[...globalThis.paperProbes.values()].reverse().find(p=>p.file()===file).rejectClose=true;app.quit();},a);
  await A2.getByText(/Synthetic recovery save failure/).first().waitFor();
  assert.equal(app.windows().length,2);await B2.evaluate(()=>window.testAppend('\n% still editable'));
  assert.match(await B2.evaluate(()=>window.testSource()),/still editable/);
  await app.evaluate((_,file)=>{[...globalThis.paperProbes.values()].reverse().find(p=>p.file()===file).rejectClose=false;},a);
  check('A failed recovery flush during Quit kept both windows available for retry.');
  assert.deepEqual(results.errors,[]);
 } catch(error) {
  if(app) for(const [index,page] of app.windows().entries()) {
    try { results['window'+index]=await page.locator('body').innerText({timeout:1500}); } catch {}
  }
  throw error;
} finally {
  if(app){const child=app.process();await app.evaluate(({app})=>app.exit(0)).catch(()=>{});await poll(async()=>child.exitCode!==null||child.signalCode!==null,'owned app exit');}
  results.runDirectory=root;await fs.writeFile(path.join(evidence,'paper-windows.json'),JSON.stringify(results,null,2));console.log('Evidence',evidence);
}
