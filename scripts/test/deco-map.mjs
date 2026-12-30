// Which devices the Network Map and Devices put behind a Deco (src/lib/deco.ts), and
// that those on the router's own Wi-Fi stay there. Usage: node scripts/test/deco-map.mjs (Node 22.18 or later)
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert';
const d = mkdtempSync(join(tmpdir(), 'map-'));
writeFileSync(join(d,'ubus.ts'), `export class UbusError extends Error{ code:any; constructor(c:any){super('');this.code=c} }; export const st:any={}; export async function call(){ st.n=(st.n||0)+1; if(st.fail) throw new UbusError(st.fail); return st.s }`);
writeFileSync(join(d,'net.ts'), `export type Band=any; export type Client=any; export const guessKind=()=>'d-generic'; export const all:any[]=[]; export async function getAllClients(){return all}`);
writeFileSync(join(d,'deco.ts'), readFileSync(new URL('../../src/lib/deco.ts', import.meta.url),'utf8').replace("'./ubus'","'./ubus.ts'").replace("'./net'","'./net.ts'"));
const u = p => import(pathToFileURL(join(d,p)).href); const {st}=await u('ubus.ts'), {all}=await u('net.ts'), {getMap,getDecoLinks}=await u('deco.ts');
const c=(mac,ip,band,online,name=mac)=>({id:mac,mac,ip,band,online,name,ssid:'',signal:0});
all.push(c('AA:00','1.1','wired',true,'Unit'), c('BB:01','1.2','wired',true,'1.2'), c('BB:02','1.3','5',true,'RouterWifi'), c('BB:03','1.4','wired',true,'Direct'), c('BB:04','1.5','wired',false,'Old'), c('CC:09','1.1x','wired',true,'x'));
const nodes=[{mac:'aa:00',ip:'9.9',name:'Main'},{mac:'aa:01',ip:'1.1x',name:'Two'}];
const cl=(mac,link,name)=>({mac,ip:'',link,name,node:'aa:00',sure:!!link});
st.s={configured:true,error:'',tried:1000,time:1000,data:{nodes,clients:[cl('bb:01','cable','Phone'),cl('bb:02','5 GHz','n'),cl('bb:05','','New')]}};
let r=await getMap(); const by=Object.fromEntries(r.clients.map(x=>[x.name,x]));
assert.deepEqual(Object.keys(by).sort(),['Direct','New','Phone','RouterWifi']); assert.equal(by.Phone.deco,'aa:00'); assert.equal(by.Phone.band,'wired'); assert.equal(by.Phone.ip,'1.2'); assert(!by.RouterWifi.deco); assert(!by.New.sure);
st.s.tried=2000; r=await getMap(); assert.equal(r.units.length,0); assert.equal(r.clients.length,5);
st.s.tried=1000; st.s.error='login'; assert.equal((await getMap()).units.length,0);
st.s.error=''; st.s.last={'bb:04':{node:'aa:01',link:'wifi',sure:false},'bb:03':{node:'aa:01',link:'cable',sure:true},'bb:02':{node:'aa:01',link:'cable',sure:true}};
let l=await getDecoLinks(all); assert.deepEqual(Object.keys(l).sort(),['BB:01','BB:04']); assert.deepEqual(l['BB:01'],{unit:'Deco Main',sure:true,band:'wired',how:'Wired'}); assert.deepEqual(l['BB:04'],{unit:'Deco Two',sure:false,band:'?',how:'Wireless'});
st.s.error='login'; l=await getDecoLinks(all); assert.deepEqual(Object.keys(l),['BB:04']);
// The router's own Wi-Fi next to a Deco.
{ const w=(mac,band,online,ssid,signal)=>({id:mac,mac,ip:'5.'+mac,band,online,name:mac,ssid,signal});
  all.length=0; all.push(w('D:1','5',true,'Home',4), w('D:2','?',true,'Home',3), w('D:3','?',true,'',3), w('D:4','24',false,'Home',0), w('D:5','wired',true,'',4), w('D:6','5',false,'Home',0), w('D:7','6',true,'Home',2));
  const macs=['d:1','d:2','d:3','d:5','d:6'];
  st.s={configured:true,error:'',tried:1000,time:1000,data:{nodes,clients:macs.map(m=>cl(m,'5 GHz',m))},last:Object.fromEntries([...macs,'d:4','d:7'].map(m=>[m,{node:'aa:00',link:'5 GHz',sure:true}]))};
  assert.deepEqual(Object.keys(await getDecoLinks(all)),['D:5']);            // Devices: only the one behind the Deco
  const m=Object.fromEntries((await getMap()).clients.map(x=>[x.mac,x]));
  for (const k of ['D:1','D:2','D:3','D:7']) { assert(!m[k].deco,k); assert.equal(m[k],all.find(a=>a.mac===k)); }  // untouched: band, network, signal
  assert.equal(m['D:5'].deco,'aa:00'); assert.equal(m['D:6'].deco,'aa:00');  // moved from the router's Wi-Fi to a Deco
  assert(!m['D:4']); }
st.s={configured:false}; assert.deepEqual(await getDecoLinks(all),{}); assert.equal((await getMap()).units.length,0);
st.fail=-1; await getMap(); let k=st.n; await getMap(); assert.equal(st.n,k+1); st.fail=-32002; await getMap(); const n=st.n; await getMap(); assert.equal(st.n,n); await getMap(true); assert.equal(st.n,n+1); console.log('=== DECO MAP OK ===');
