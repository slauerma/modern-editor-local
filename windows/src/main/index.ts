import { app, BrowserWindow, dialog, Menu } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareRuntimeStorage, runtimeLocation } from './runtime-storage.ts';
import { ToolSettingsService } from './tool-settings.ts';
import { editorAuthor, predecessorCredit } from '../shared/editor-credits.ts';
import { DebugStore } from './debug-store.ts';
import { UsageStore } from './usage-store.ts';
import { RecentProjectStore } from './recent-projects.ts';
import { PaperWindows, type PaperWindow } from './paper-windows.ts';
import { editorSession } from './editor-window.ts';
import type { PaperLocation } from './paper-location.ts';

app.setName('Modern Codex Editor');
const runtimeOverride = process.env.MODERN_EDITOR_RUNTIME_DIR;
const userData = app.getPath('userData'), runtime = runtimeLocation(userData, runtimeOverride);
// Tests opt into a completely separate runtime and Electron profile. Normal
// source launches keep both outside the checkout, so updates cannot remove papers.
if (runtimeOverride) app.setPath('userData', path.join(path.dirname(runtime), path.basename(runtime) + '-electron'));
const primaryInstance = app.requestSingleInstanceLock();
if (!primaryInstance) app.quit();
const documentFile = path.join(__dirname, 'renderer/index.html');
const documentURL = pathToFileURL(documentFile).href;
const windows = new PaperWindows(documentURL, initial => createWindow(initial));
const recents = new RecentProjectStore(runtime);
const debug = new DebugStore(path.join(runtime, 'debugging'));
const usage = new UsageStore(path.join(runtime, 'usage'));
const tools = new ToolSettingsService(runtime, undefined, app.getAppPath());
let storageNotices: string[] = [];
function send(command: string) { windows.focused()?.window.webContents.send('menu:command', command); }
app.on('second-instance', () => windows.focus(windows.focused()));
app.on('before-quit', event => windows.beforeQuit(event));

async function createWindow(initial: PaperLocation | null, restoreLast = false) {
  windows.checkOpen();
  const window = new BrowserWindow({ width: 1450, height: 960, minWidth: 960, minHeight: 640, title: 'Modern Codex Editor', backgroundColor: '#f7f8f6', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const slot = { window, paper: initial?.path ?? null, location: initial ?? undefined, initial, restoreLast, crashed: false } as PaperWindow;
  slot.session = editorSession(slot, windows, runtime, recents, storageNotices, debug, usage);
  windows.register(slot);
  try {
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => { if (url !== documentURL) event.preventDefault(); });
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.webContents.on('console-message', details => { if (['warning', 'error'].includes(details.level)) console.error('Renderer:', details.message); });
    await window.loadFile(documentFile);
  } catch (error) { window.destroy(); throw error; }
  console.log('Modern Codex Editor ready. Local interface; no HTTP server.');
}
if (primaryInstance) app.whenReady().then(async () => {
  const storage = await prepareRuntimeStorage({ directory: runtime, isolated: runtimeOverride !== undefined, legacyDirectory: app.isPackaged ? userData : path.join(app.getAppPath(), '.runtime') });
  storageNotices = storage.notices;
  const settings = await tools.load();
  storageNotices.push(...settings.notices);
  windows.setTools(settings.settings);
  app.setAboutPanelOptions({ applicationName: 'Modern Codex Editor', applicationVersion: app.getVersion(),
    authors: [editorAuthor], copyright: `© 2026 ${editorAuthor}. MIT license.`, credits: predecessorCredit,
    website: 'https://github.com/slauerma/modern-editor-local' });
  const onWindows = process.platform === 'win32';
  const settingsItem: Electron.MenuItemConstructorOptions = { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('settings') };
  const help: Electron.MenuItemConstructorOptions = { label: 'Help and shortcuts…', accelerator: onWindows ? 'F1' : undefined, click: () => send('help') };
  const exit: Electron.MenuItemConstructorOptions = { label: onWindows ? 'Exit' : 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() };
  const separator: Electron.MenuItemConstructorOptions = { type: 'separator' };
  const about: Electron.MenuItemConstructorOptions = { role: 'about' };
  const menu: Electron.MenuItemConstructorOptions[] = [
    ...(onWindows ? [] : [{ label: 'Modern Codex Editor', submenu: [about, settingsItem, separator, exit] }]),
    { label: 'File', submenu: [{ label: 'New paper window', accelerator: 'CmdOrCtrl+Shift+N', click: () => { void windows.newWindow().catch(e => dialog.showErrorBox('New paper window', String(e))); } }, { label: 'Open paper…', accelerator: 'CmdOrCtrl+O', click: () => send('open') }, { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('save') }, { label: 'Compile', accelerator: 'CmdOrCtrl+B', click: () => send('compile') }, { label: 'Compile (alternate shortcut)', accelerator: 'CmdOrCtrl+T', click: () => send('compile') }, { type: 'separator' }, { label: 'Close project', click: () => send('close-project') }, { role: 'close', ...(onWindows ? { accelerator: 'Ctrl+W' } : {}) }, ...(onWindows ? [separator, settingsItem, exit] : [])] },
    { label: 'Edit', submenu: [
      // Source edits and review decisions share CodeMirror history, including menu shortcuts.
      { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => send('undo') },
      { label: 'Redo', accelerator: onWindows ? 'Ctrl+Y' : 'CmdOrCtrl+Shift+Z', click: () => send('redo') },
      ...(onWindows ? [{ label: 'Redo', accelerator: 'Ctrl+Shift+Z', visible: false, acceleratorWorksWhenHidden: true, click: () => send('redo') }] : []),
      { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle', ...(onWindows ? { label: 'Paste as plain text', accelerator: 'Ctrl+Shift+V' } : {}) }, { role: 'delete' }, { type: 'separator' }, { role: 'selectAll' }
    ] }, { label: 'Find', submenu: [{ label: 'Find in focused pane…', accelerator: 'CmdOrCtrl+F', click: () => send('find') }] }, { label: 'Navigate', submenu: [{ label: 'Back to previous position', accelerator: 'CmdOrCtrl+Alt+Left', click: () => send('navigation-back') }, { label: 'Outline…', accelerator: 'CmdOrCtrl+Shift+O', click: () => send('outline') }, { label: 'Show in PDF', accelerator: 'CmdOrCtrl+Shift+J', click: () => send('show-in-pdf') }] }, { label: 'View', submenu: [{ label: 'Toggle PDF', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('pdf') }, { label: 'Show/hide toolbar', accelerator: 'CmdOrCtrl+Shift+M', click: () => send('toolbar') }, { label: 'Focus source', accelerator: 'CmdOrCtrl+1', click: () => send('focus-source') }, { label: 'Focus comments', accelerator: 'CmdOrCtrl+2', click: () => send('focus-comments') }, { label: 'Show/hide comments', click: () => send('comments') }, { label: 'Codex Side Chat…', accelerator: 'CmdOrCtrl+Shift+H', click: () => send('help-chat') }, ...(onWindows ? [] : [help]), { role: 'toggleDevTools' }, { role: 'togglefullscreen' }] }
  ];
  if (onWindows) menu.push({ label: 'Help', submenu: [help, separator, about] });
  if (process.platform === 'darwin') menu.push({ role: 'windowMenu' });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  await debug.state();
  await createWindow(null, true);
}).catch(error => { console.error(error); dialog.showErrorBox('Modern Editor could not start', String(error instanceof Error ? error.message : error) + '\nOriginal files were preserved. Check the storage location and permissions before trying again.'); app.exit(1); });
app.on('window-all-closed', () => app.quit());
