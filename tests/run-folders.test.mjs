import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir,mkdtemp,readdir,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {removeRunFolder} from '../scripts/run-folders.mjs';

const GUID='0123456789abcdef0123456789abcdef';
const quiet=()=>{};
async function artifacts(t){
  const root=await mkdtemp(join(tmpdir(),'sidelook-run-folders-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return root;
}
async function folder(...parts){
  const path=join(...parts);
  await mkdir(join(path,'nested'),{recursive:true});
  await writeFile(join(path,'nested','file.txt'),'x');
  return path;
}

test('a run removes only the folder it names',async t=>{
  const root=await artifacts(t);
  const mine=[await folder(root,'windows-9.9.9',`payload-${GUID}`),await folder(root,'windows-9.9.9',`webview2-${GUID}`),await folder(root,'desktop-profile-AbC123'),await folder(root,'native-content-1798595733883')];
  const older=[await folder(root,'windows-9.9.9',`payload-${GUID.replace('0','f')}`),await folder(root,'desktop-profile-Older1'),await folder(root,'native-content-1798595733882')];
  await writeFile(join(root,'windows-9.9.9','Sidelook-9.9.9-Windows-x64.exe'),'exe');
  for(const path of mine) assert.equal(await removeRunFolder(path,{root,log:quiet}),true);
  assert.deepEqual(mine.filter(existsSync),[]);
  assert.deepEqual(older.filter(path=>!existsSync(path)),[]);
  assert.deepEqual((await readdir(join(root,'windows-9.9.9'))).sort(),['Sidelook-9.9.9-Windows-x64.exe',`payload-${GUID.replace('0','f')}`]);
});

test('anything that is not a run folder under .artifacts is refused',async t=>{
  const root=await artifacts(t);const outside=await artifacts(t);
  const kept=[root,await folder(root,'windows-9.9.9'),await folder(root,'windows-9.9.9','node'),await folder(root,'agent-learning'),await folder(root,'a','b',`payload-${GUID}`),await folder(outside,`payload-${GUID}`)];
  for(const path of kept) await assert.rejects(removeRunFolder(path,{root,log:quiet}),/Refusing to remove/);
  await assert.rejects(removeRunFolder(join(root,'desktop-profile-AbC123','..','..'),{root,log:quiet}),/Refusing to remove/);
  await assert.rejects(removeRunFolder('',{root,log:quiet}),/Refusing to remove/);
  assert.deepEqual(kept.filter(path=>!existsSync(path)),[]);
});

test('a link inside a run folder is removed without touching what it points at',async t=>{
  const root=await artifacts(t);
  const target=await folder(root,'user-files');const mine=await folder(root,'desktop-profile-AbC123');
  await symlink(target,join(mine,'link'),'junction');
  assert.equal(await removeRunFolder(mine,{root,log:quiet}),true);
  assert.equal(existsSync(mine),false);
  assert.equal(existsSync(join(target,'nested','file.txt')),true);
});

test('a folder still in use is retried, then reported and kept',{skip:process.platform!=='win32'&&'only Windows locks a working folder'},async t=>{
  const root=await artifacts(t);const mine=await folder(root,'native-content-1798595733882');
  const holder=spawn(process.execPath,['-e','console.log(1);setInterval(()=>{},1000)'],{cwd:mine,stdio:['ignore','pipe','ignore']});
  const gone=once(holder,'exit');t.after(()=>holder.kill());
  await once(holder.stdout,'data');
  const lines=[];
  assert.equal(await removeRunFolder(mine,{root,tries:2,wait:20,log:line=>lines.push(line)}),false);
  assert.equal(existsSync(mine),true);
  assert.equal(lines.length,1);assert.match(lines[0],/^WARNING: could not remove .*native-content-1798595733882 \(E[A-Z]+\)/);
  setTimeout(()=>holder.kill(),200);
  assert.equal(await removeRunFolder(mine,{root,wait:100,log:quiet}),true);
  assert.equal(existsSync(mine),false);await gone;
});
