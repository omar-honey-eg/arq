const { contextBridge, ipcRenderer } = require('electron');
const fs = require('fs');
const path = require('path');

/* مسار البيانات بييجي من الـmain، والقراءة متزامنة قبل تحميل الصفحة */
function readBoot(){
  try{
    const dir = ipcRenderer.sendSync('aqr:dataPathSync');
    if (!dir) return null;
    const file = path.join(dir, 'agzakhana-data.json');
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    return null;
  }catch(e){ return null; }
}

contextBridge.exposeInMainWorld('aqrDesktop', {
  boot: readBoot(),
  write: (str) => ipcRenderer.send('aqr:write', str),
  backup: (str) => ipcRenderer.send('aqr:backup', str),
  dataPath: () => ipcRenderer.invoke('aqr:dataPath'),
  print: () => ipcRenderer.invoke('aqr:print')
});
