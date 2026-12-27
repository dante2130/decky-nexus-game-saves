import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const {outputText} = ts.transpileModule(readFileSync('src/versions.ts','utf8'),{
  compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.ESNext}
});
const {kind, defaultView, toggleKind, visibleVersions} = await import('data:text/javascript;base64,'+Buffer.from(outputText).toString('base64'));
const labels = JSON.parse(readFileSync('src/i18n/en.json','utf8'));
const versions = [{id:'4',size:8,auto:false},{id:'3',size:4,auto:true},{id:'2',size:2,onExit:true},{id:'1',size:6,auto:false}];
function list(options={}) { return visibleVersions(versions,{...defaultView,...options},labels,'en'); }
const ids = options => list(options).map(v=>v.id).join('');
test('date and size order leave backup identities and original history intact',()=>{
  assert.equal(ids(),'4321');
  assert.equal(ids({descending:false}),'1234');
  assert.equal(ids({sort:'size'}),'4132');
  assert.equal(ids({sort:'size',descending:false}),'2314');
  assert.equal(list({sort:'size'})[1],versions[3]);
  assert.equal(versions.map(v=>v.id).join(''),'4321');
});
test('filter multiple statuses, clear selection, and handle empty matches',()=>{
  const selected=toggleKind(['manual'],'exit');
  assert.equal(ids({selected}),'421');
  assert.equal(ids({selected:['damaged']}),'');
  assert.equal(kind({damaged:true,auto:true}),'damaged');
  assert.equal(ids({selected:toggleKind(['manual'],'manual')}),'4321');
});
test('group by status and sort within each group, or reverse creation type order',()=>{
  assert.equal(ids({grouped:true,sort:'size',descending:false}),'3142');
  assert.equal(ids({sort:'kind',descending:false}),'3412');
  assert.equal(ids({sort:'kind'}),'2413');
});
