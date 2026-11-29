import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { otherPaperOwner, type PaperLocation } from './paper-location.ts';
import type { ToolSettings } from '../shared/tool-settings.ts';

type Action = (...args: any[]) => unknown;
interface Session {
  handlers: Map<string, Action>;
  openPaper(): string | undefined;
  setTools(settings: ToolSettings): void;
  toolsBusy(): boolean;
  changingSetup(): boolean;
  prepareAfterCrash(): Promise<void>;
}
type Closing = { promise: Promise<void>; resolve(): void; reject(error: Error): void };
export interface PaperWindow {
  window: BrowserWindow;
  paper: string | null;
  initial: PaperLocation | null;
  location?: PaperLocation;
  restoreLast: boolean;
  crashed: boolean;
  closing?: Closing;
  session: Session;
}

export class PaperWindows {
  private slots = new Map<number, PaperWindow>();
  private channels = new Set<string>();
  private claims = Promise.resolve();
  private cleanup: PaperWindow | null = null;
  private lastFocused: PaperWindow | null = null;
  private homeChat: PaperWindow | null = null;
  private quitting = false;
  private quitReady = false;
  private settings?: ToolSettings;
  constructor(private documentURL: string, private launch: (initial: PaperLocation | null) => Promise<void>) {}
  register(slot: PaperWindow) {
    const id = slot.window.webContents.id;
    this.slots.set(id, slot);
    if (this.settings) slot.session.setTools(this.settings);
    for (const key of slot.session.handlers.keys()) {
      if (this.channels.has(key)) continue;
      this.channels.add(key);
      ipcMain.handle(key, (event, ...args) => {
        const owner = this.slots.get(event.sender.id);
        if (!owner || event.sender !== owner.window.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url.split('#')[0] !== this.documentURL) throw new Error('Untrusted application request.');
        return owner.session.handlers.get(key)!(...args);
      });
    }
    slot.window.on('focus', () => { this.lastFocused = slot; });
    slot.window.on('page-title-updated', event => event.preventDefault());
    slot.window.on('close', event => {
      event.preventDefault();
      void this.prepare(slot).then(() => {
        if (!this.quitting && !slot.window.isDestroyed()) slot.window.destroy();
      }).catch(() => {});
    });
    slot.window.on('closed', () => {
      this.slots.delete(id);
      this.refreshTitles();
      if (this.lastFocused === slot) this.lastFocused = null;
      this.releaseCleanup(slot);
      this.releaseChat(slot);
      slot.closing?.resolve();
    });
  }
  refreshTitles() {
    const windows = [...this.slots.values()].filter(slot => !slot.window.isDestroyed());
    const files = windows.flatMap(slot => slot.session.openPaper() ?? []);
    for (const slot of windows) {
      const file = slot.session.openPaper();
      let title = 'Modern Codex Editor';
      if (file) {
        const name = path.basename(file), peers = files.filter(other => other !== file && path.basename(other) === name);
        let label = name;
        if (peers.length) {
          const parents = [file, ...peers].map(p => path.dirname(p).split(path.sep));
          let depth = 1;
          const folder = (parts: string[]) => parts.slice(-depth).join(path.sep) || path.parse(file).root;
          while (depth <= parents[0].length && parents.slice(1).some(parts => folder(parts) === folder(parents[0]))) depth++;
          label += ' — ' + folder(parents[0]);
        }
        title = label + ' — ' + title;
      }
      slot.window.setTitle(title);
    }
  }
  focused() {
    const focused = BrowserWindow.getFocusedWindow();
    return (focused && this.slots.get(focused.webContents.id)) || this.lastFocused || [...this.slots.values()].at(-1);
  }
  focus(slot?: PaperWindow) {
    if (!slot || slot.window.isDestroyed()) return;
    if (slot.window.isMinimized()) slot.window.restore();
    if (process.platform === 'darwin') app.focus({ steal: true });
    this.lastFocused = slot;
    slot.window.show(); slot.window.focus();
  }
  checkOpen() {
    if (this.quitting || this.cleanup) throw new Error('Finish closing or cancel the cleanup preview before opening another paper.');
  }
  async newWindow() { this.checkOpen(); await this.launch(null); }
  // Serialize path claims. Recheck hard links against the live files since Save can replace an inode.
  claim(slot: PaperWindow, location: PaperLocation, preserveCurrent = false): Promise<boolean> {
    const decision = this.claims.then(async () => {
      const file = location.path;
      const owner = await otherPaperOwner(location, [...this.slots.values()].filter(other => other !== slot));
      this.checkOpen();
      if (slot.closing || slot.window.isDestroyed()) throw new Error('This paper window is closing.');
      if (owner) { this.focus(owner); return false; }
      if (slot.paper && slot.paper !== file && await otherPaperOwner(location, [slot])) { this.focus(slot); return false; }
      if (slot.paper && (slot.paper !== file || preserveCurrent)) return { launched: this.launch(location) };
      slot.paper = file;
      slot.location = location;
      return true;
    });
    this.claims = decision.then(() => {}, () => {});
    return decision.then(async value => { if (typeof value === 'boolean') return value; await value.launched; return false; });
  }
  get isQuitting() { return this.quitting; }
  otherPaper(slot: PaperWindow) { return [...this.slots.values()].find(other => other !== slot && other.paper)?.location ?? null; }
  reserveCleanup(slot: PaperWindow) {
    if (this.slots.size !== 1) throw new Error('Close the other paper windows before clearing editing data.');
    if (this.quitting || slot.closing) throw new Error('This paper window is closing.');
    if (this.cleanup && this.cleanup !== slot) throw new Error('Another window is inspecting editing data.');
    this.cleanup = slot;
  }
  releaseCleanup(slot: PaperWindow) { if (this.cleanup === slot) this.cleanup = null; }
  claimChat(slot: PaperWindow) {
    if (this.homeChat && this.homeChat !== slot) throw new Error('Editor Help is busy in another window. Finish its request or save its pending reply there, then try again.');
    this.homeChat = slot;
  }
  releaseChat(slot: PaperWindow) { if (this.homeChat === slot) this.homeChat = null; }
  toolsBusy() { return [...this.slots.values()].some(slot => slot.session.toolsBusy()); }
  changingSetup() { return [...this.slots.values()].some(slot => slot.session.changingSetup()); }
  setTools(settings: ToolSettings) {
    this.settings = settings;
    for (const slot of this.slots.values()) {
      slot.session.setTools(settings);
      slot.window.webContents.send('menu:command', 'review-model-changed');
    }
  }
  private prepare(slot: PaperWindow) {
    if (slot.closing) return slot.closing.promise;
    let resolve!: () => void, reject!: (error: Error) => void;
    const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    slot.closing = { promise, resolve, reject };
    const request = () => {
      if (slot.crashed) void slot.session.prepareAfterCrash().then(resolve, e => this.failed(slot, String(e)));
      else slot.window.webContents.send('window:close-requested');
    };
    if (!slot.crashed && slot.window.webContents.isLoadingMainFrame()) slot.window.webContents.once('did-finish-load', request);
    else request();
    return promise;
  }
  ready(slot: PaperWindow) { slot.closing?.resolve(); }
  failed(slot: PaperWindow, message: string) {
    slot.closing?.reject(new Error(message)); slot.closing = undefined;
  }
  beforeQuit(event: Electron.Event) {
    if (this.quitReady || !this.slots.size) return;
    event.preventDefault();
    if (this.quitting) return;
    this.quitting = true;
    const slots = [...this.slots.values()];
    void Promise.allSettled(slots.map(slot => this.prepare(slot))).then(results => {
      if (results.some(result => result.status === 'rejected')) {
        this.quitting = false;
        for (const slot of slots) {
          slot.closing = undefined;
          if (!slot.window.isDestroyed() && !slot.crashed) slot.window.webContents.send('menu:command', 'close-cancelled');
        }
        return;
      }
      this.quitReady = true;
      for (const slot of slots) if (!slot.window.isDestroyed()) slot.window.destroy();
      app.quit();
    });
  }
}
