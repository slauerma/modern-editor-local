// Compile a generated paper or Beamer/BMP fixture through the actual editor window.
// Read pixels only from this isolated app's own PDF canvas.
'use strict';
const { app, dialog, ipcMain, shell } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { read, write, hash } = require('./live-data.cjs');
const work = process.env.ME_TEX_WORK;
const fixture = process.env.ME_TEX_FIXTURE;
if (!['article','slide'].includes(fixture) || !work || !path.isAbsolute(work) ||
    process.env.MODERN_EDITOR_RUNTIME_DIR !== path.join(work,'ui-'+fixture+'-runtime') ||
    read(path.join(work,'result.json')).runId !== process.env.ME_TEX_RUN) throw new Error('Use the local TeX test launcher.');
const paper = fixture === 'article' ? path.join(work,'ui article','paper.tex') : path.join(work,'disposable slide deck','slides.tex');
const source = fs.readFileSync(paper,'utf8');
const receipt = path.join(work,'native-'+fixture+'-pdf.json'), state = { runId: process.env.ME_TEX_RUN, pid: process.pid, stage:'startup', normalQuit:false };
let failed = false, ending = false, resumed = false, opened, clicked = false, built, picked = false;
const step = label => { state.stage = label; write(receipt,state); };
function fail(code) { if (!failed) { failed = true; state.failure = code; write(receipt,state); app.exit(1); } }
function check(value, code) { if (!value) throw Object.assign(new Error(code),{check:code}); }
async function until(probe, timeout = 30000) {
  const end = Date.now()+timeout;
  while (!failed && Date.now()<end) { const value = await probe(); if (value) return value; await delay(100); }
  check(false,state.stage+'-timeout');
}
const register = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, handler) => {
  if (channel === 'setup:models') return register(channel,() => []);
  if (/^codex:(?:review|reply|chat|feedback|preamble|build-help|changes-plan|arrange-changes|changes-visual)/.test(channel) ||
      ['setup:sign-in','setup:check','usage:limits'].includes(channel)) return register(channel,() => fail('unexpected-provider-operation'));
  if (!['project:open','project:resume','build:compile'].includes(channel)) return register(channel,handler);
  return register(channel,async (...args) => {
    try {
      if (channel === 'build:compile') check(clicked && !built && args[1].projectId === opened.id && args[1].text === source,
        'unexpected-editor-compile');
      const result = await handler(...args);
      if (channel === 'project:resume') { check(!result,'unexpected-restored-paper'); resumed = true; }
      if (channel === 'project:open') { check(result.path === paper,'unexpected-paper'); opened = result; }
      if (channel === 'build:compile') {
        if (!result.success || !result.clean || !result.dependenciesVerified) {
          const messages = result.diagnostics.map(d => d.message).join('\n');
          fs.writeFileSync(path.join(work,'native-'+fixture+'-compile.log'), messages + '\n' + result.log.slice(-20000),{ flag:'wx' });
          check(false,'editor-compile-failed');
        }
        built=result;
      }
      return result;
    } catch (e) { fail(e.check || channel.replace(':','-')+'-failed'); throw e; }
  });
};
dialog.showOpenDialog = async (...args) => {
  check(!picked && args.at(-1)?.title === 'Open a LaTeX or text document','unexpected-dialog'); picked=true;
  return { canceled:false, filePaths:[paper] };
};
dialog.showErrorBox = () => fail('editor-error-dialog');
shell.openExternal = async () => fail('unexpected-external-url');
function canvasCheck(fixture) {
  const canvas = [...document.querySelectorAll('.pdf-pane canvas[aria-label="PDF page 1, rendered"]')].find(c => c.getClientRects().length);
  const text = canvas?.parentElement.querySelector('.textLayer')?.textContent ?? '';
  if (!canvas || !text.includes(fixture === 'article' ? 'allocation problem' : 'Bitmap verification')) return null;
  const { width:w, height:h } = canvas;
  if (w < 50 || h < 50 || w*h > 20000000) return null;
  const pixels = canvas.getContext('2d').getImageData(0,0,w,h).data;
  if (fixture === 'article') {
    let ink = 0;
    for (let i=0;i<pixels.length;i+=8) {
      if (pixels[i+3]>200 && pixels[i]<96 && pixels[i+1]<96 && pixels[i+2]<96 && ++ink>=20)
        return { renderedCanvas:true, articleTextVerified:true, width:w, height:h };
    }
    return null;
  }
  const colors = [[40,80,210],[230,80,70],[40,160,210],[230,160,70]];
  const centers = colors.map(() => ({x:0,y:0,n:0}));
  for (let y=0;y<h;y+=3) for (let x=0;x<w;x+=3) {
    const index = 4*(w*y+x);
    const color = colors.findIndex(rgb => rgb.every((v,j) => Math.abs(pixels[index+j]-v) < 28));
    if (color<0) continue;
    const a=centers[color]; a.n++; a.x+=x; a.y+=y;
  }
  if (!centers.every(a => a.n >= 12)) return null;
  for (const a of centers) { a.x/=a.n; a.y/=a.n; }
  const [tl,tr,bl,br]=centers;
  if (Math.min(tr.x,br.x)-Math.max(tl.x,bl.x)<8 || Math.min(bl.y,br.y)-Math.max(tl.y,tr.y)<4) return null;
  return { renderedCanvas:true, slideTitleVerified:true, fourQuadrantsInOrder:true, width:w, height:h };
}
async function drive(win) {
  const wc=win.webContents, js=code=>wc.executeJavaScript(code);
  await js(fs.readFileSync(path.join(__dirname,'read-editor.js'),'utf8'));
  step('open-'+fixture); await until(()=>resumed); wc.send('menu:command','open');
  await until(async ()=>opened && await js('window.pilotSource()') === source);
  const expectedShortcut = process.platform === 'win32' ? 'Ctrl+T or Ctrl+B' : 'Command+T or Command+B';
  const title = await js("Array.from(document.querySelectorAll('.toolbar-actions button')).find(x=>x.textContent.trim()==='Compile')?.title");
  check(title === 'Compile current draft · '+expectedShortcut,'wrong-platform-compile-shortcut');
  state.compileShortcut = expectedShortcut;
  step('click-compile'); clicked=true;
  await until(()=>js(`(() => {
    const b=[...document.querySelectorAll('.toolbar-actions button')].find(x=>x.textContent.trim()==='Compile' &&
      x.getClientRects().length && !x.disabled && !x.closest('[inert]'));
    if (b) b.click(); return !!b;
  })()`));
  step('compile-'+fixture); await until(()=>built,150000);
  step('inspect-rendered-'+fixture);
  const evidence=await until(()=>js('('+canvasCheck.toString()+')('+JSON.stringify(fixture)+')'));
  check(await js('window.pilotSource()') === source && fs.readFileSync(paper,'utf8') === source,'editor-source-changed');
  Object.assign(state,evidence,{ sourceSha256:hash(source), buildId:built.id });
  step('normal-quit'); ending=true;
  app.once('will-quit',()=>{state.normalQuit=true; write(receipt,state);}); app.quit();
}
if (process.platform === 'darwin') { app.once('ready',()=>app.setActivationPolicy('prohibited')); app.focus=()=>{}; }
app.once('browser-window-created',(_event,win)=>{
  if (process.platform==='darwin') {
    win.setFocusable(false); win.hide(); win.show=()=>{}; win.focus=()=>{}; win.webContents.setBackgroundThrottling(false);
  }
  win.setContentSize(1440,900);
  win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    (_details,done)=>{done({cancel:true});fail('unexpected-network-request');});
  win.webContents.once('render-process-gone',()=>{if(!ending)fail('renderer-exited');});
  win.webContents.once('did-finish-load',()=>drive(win).catch(e=>fail(e.check || state.stage+'-failed')));
});
try { step('startup'); require('./dist/main.cjs'); } catch { fail('editor-startup-failed'); }
