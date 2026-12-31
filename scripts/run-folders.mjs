// A Windows build and each Windows check unpack the whole app into a folder of their own under .artifacts, about 500 MB a time.
// The run that made a folder removes it once it has passed. A failed run never gets this far, so its evidence stays.
import {rm} from 'node:fs/promises';
import {basename,isAbsolute,relative,resolve,sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const ARTIFACTS=resolve(import.meta.dirname,'../.artifacts');
// The unique names the runs generate. Installers, archives, reports and every other folder fall outside this list.
const RUN_FOLDER=/^(?:(?:payload|webview2)-[0-9a-f]{32}|desktop-profile-[A-Za-z0-9]{6}|native-content-\d{13})$/;

export async function removeRunFolder(path,{root=ARTIFACTS,tries=20,wait=500,log=console.log}={}){
  const folder=resolve(path),inside=relative(root,folder);
  if(!RUN_FOLDER.test(basename(folder)) || isAbsolute(inside) || inside.startsWith('..') || inside.split(sep).length>2) throw new Error(`Refusing to remove ${folder}: it is not a run folder under ${root}.`);
  // Windows holds files for a moment after the app that used them exits.
  for(let attempt=1;;attempt++){
    try{await rm(folder,{recursive:true,force:true});log(`Removed this run's ${inside}`);return true;}
    catch(error){
      if(attempt>=tries){log(`WARNING: could not remove ${folder} (${error.code}). The run itself passed; delete that folder by hand.`);return false;}
      await delay(wait);
    }
  }
}

// build-windows.ps1 passes the folders it made.
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) for(const path of process.argv.slice(2)) await removeRunFolder(path);
