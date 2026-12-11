const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const DATA_DIR = app.getPath('userData');
const DATA_FILE = path.join(DATA_DIR, 'agzakhana-data.json');
const BK_DIR = path.join(DATA_DIR, 'backups');

function ensureDirs(){
  try{ fs.mkdirSync(DATA_DIR, { recursive: true }); }catch(e){}
  try{ fs.mkdirSync(BK_DIR, { recursive: true }); }catch(e){}
}
function readData(){
  ensureDirs();
  try{ return fs.readFileSync(DATA_FILE, 'utf8'); }catch(e){ return null; }
}
function writeData(str){
  ensureDirs();
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, str, 'utf8');
  fs.renameSync(tmp, DATA_FILE);          /* كتابة آمنة: مفيش ملف نص/نص */
  return true;
}
function writeBackup(str){
  ensureDirs();
  const d = new Date();
  const name = 'backup-' + d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0') + '.json';
  fs.writeFileSync(path.join(BK_DIR, name), str, 'utf8');
  /* احتفظ بآخر ٣٠ نسخة */
  try{
    const files = fs.readdirSync(BK_DIR).filter(f => f.startsWith('backup-')).sort();
    while(files.length > 30){ fs.unlinkSync(path.join(BK_DIR, files.shift())); }
  }catch(e){}
  return name;
}

let win = null;
function createWindow(){
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1024, minHeight: 700,
    backgroundColor: '#0b1c3d',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

app.whenReady().then(() => {
  ensureDirs();
  ipcMain.on('aqr:write', (e, str) => { try{ writeData(str); }catch(err){ console.error('write', err); } });
  ipcMain.on('aqr:backup', (e, str) => { try{ writeBackup(str); }catch(err){ console.error('backup', err); } });
  ipcMain.handle('aqr:dataPath', () => DATA_DIR);
  ipcMain.handle('aqr:print', () => new Promise((resolve) => {
    try{
      win.webContents.print({ silent: true, printBackground: true, margins: { marginType: 'none' } },
        (success, reason) => resolve({ ok: !!success, reason: reason || '' }));
    }catch(e){ resolve({ ok: false, reason: String(e) }); }
  }));
  ipcMain.on('aqr:dataPathSync', (e) => { e.returnValue = DATA_DIR; });
  createWindow();
  /* تحديث أوتوماتيك من GitHub Releases */
  try{
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = true;
    autoUpdater.on('error', () => {});
    autoUpdater.checkForUpdatesAndNotify().catch(() => {});
    setInterval(() => { autoUpdater.checkForUpdatesAndNotify().catch(() => {}); }, 6 * 60 * 60 * 1000);
  }catch(e){ /* التحديث مش متاح في وضع التطوير */ }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
