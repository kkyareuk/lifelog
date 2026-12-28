// From the repo root: firebase emulators:exec --only firestore --project demo-coupon535 "node scripts/test-coupon-firestore.cjs"
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const http=require('node:http');
const {once}=require('node:events');
const fromFunctions=require('node:module').createRequire(require.resolve('../functions/package.json'));
const project='demo-coupon535';
const host=process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host||'',/^(127\.0\.0\.1|localhost):\d+$/,'Local Firestore emulator required');
process.env.GCLOUD_PROJECT=project;
process.env.GOOGLE_CLOUD_PROJECT=project;
process.env.FIREBASE_CONFIG=JSON.stringify({projectId:project});
const {google}=fromFunctions('googleapis');
let receipt;
google.androidpublisher=()=>({purchases:{products:{
 get:async()=>({data:receipt}), consume:async()=>{}
}}});
const {api,couponApi}=require('../functions');
const db=fromFunctions('firebase-admin/firestore').getFirestore();
const uid=randomUUID();
fromFunctions('firebase-admin/auth').getAuth().verifyIdToken=async()=>({uid});
const server=http.createServer((req,res)=>(req.url.endsWith('/coupons')?couponApi:api)(req,res));
// Play is simulated. The client, HTTP verification handler and local Firestore are real.
// No resume event or manual restore is fired after the purchase callback.
async function foregroundCheckout({url,coupon,mango}) {
 const account=randomUUID(),token=randomUUID(),events=[],storage=new Map();
 const buyer=db.doc('users/'+account);
 await buyer.set({entitlements:{characterSingleSlots:2}});
 await mango.update({testers:[account]});
 fromFunctions('firebase-admin/auth').getAuth().verifyIdToken=async()=>({uid:account});
 const quote=await coupon('MANGO20');
 assert.equal(quote.percent,20);
 const plugin={
  restorePurchases:async()=>{events.push('preflight');return {purchases:[]}},
  purchase:async request=>{
   assert.equal(request.discount,true);
   assert.equal(request.productId,'character_slot_1');
   assert.equal(request.offerId,'mango-first-20');
   assert(request.attempt && request.accountId);
   receipt={purchaseState:0,quantity:1,obfuscatedExternalAccountId:request.accountId,obfuscatedExternalProfileId:request.attempt};
   events.push('purchase');
   return {purchaseToken:token,products:[request.productId],purchaseState:1,acknowledged:false};
  },
  finishPurchase:async()=>{}
 };
 const auth={
  getInfo:()=>({user:{uid:account}}),getIdToken:async()=>'fixture',
  async refreshEntitlements(){
   const slots=(await buyer.get()).data().entitlements.characterSingleSlots;
   events.push('refresh:'+slots);
  }
 };
 const plugins={PlayBilling:plugin,App:{addListener(){}},Network:{getStatus:async()=>({connected:true}),addListener(){}}};
 const window={Capacitor:{isNativePlatform:()=>true,getPlatform:()=>'android',Plugins:plugins},ParallelCityAuth:auth,
  PARALLEL_CITY_CONFIG:{playBilling:{enabled:true,backendUrl:url,products:{character_slot_1:'character_slot_1'}}},addEventListener(){}};
 const document={documentElement:{lang:'ko',classList:{add(){}},style:{removeProperty(){}}},querySelector:s=>s.startsWith('meta')?{}:null,addEventListener(){}};
 const source=require('node:fs').readFileSync(require.resolve('../native-app.js'),'utf8');
 await require('node:vm').runInNewContext('(async()=>{'+source+'\n})()',{
  window,document,console,AbortSignal,setTimeout,clearTimeout,
  localStorage:{getItem:key=>storage.get(key)||null,setItem:(k,v)=>storage.set(k,v)},
  fetch:(endpoint,options)=>{
   assert.equal(endpoint,url+'/play-billing/verify');
   assert.equal(JSON.parse(options.body).purchaseToken,token);
   events.push('verify');
   return fetch(endpoint,options);
  }
 });
 const result=await window.DrawerVillagePlayBilling.purchase(quote.productId,async()=>{
  events.push('claim');
  return {...await coupon('MANGO20',quote),currency:'KRW',micros:'800000000'};
 });
 assert.equal(result.accessPending,false);
 assert.deepEqual(events,['preflight','claim','purchase','verify','refresh:3']);
 assert(![...storage.values()].some(v=>v.includes(token)));
 assert.equal((await coupon('MANGO20')).error,'used');
 await mango.update({testers:[]});
 console.log('PASS simulated foreground Android coupon checkout: one slot added before refresh, no post-purchase restore');
}
async function main(){
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port;
 async function post(path,body){
  const r=await fetch(url+path,{method:'POST',headers:{Authorization:'Bearer fixture','Content-Type':'application/json'},body:JSON.stringify(body)});
  return r.json();
 }
 const coupon=(code,expected)=>post('/android/coupons',{action:expected?'claim':'preview',code,expected});
 const user=db.doc('users/'+uid);
 const config={start:Date.now()-60000,end:Date.now()+3600000,android:true,live:false,testers:[uid]};
 await user.set({entitlements:{characterSingleSlots:3,other:42}});
 const mango=db.doc('couponCampaigns/MANGO20');
 await mango.set({...config,openEnded:true,end:null,testers:[]});
 assert.equal((await coupon('MANGO20')).error,'closed');
 await mango.update({testers:[uid]});
 await db.doc('couponCampaigns/GIFT').set({...config,kind:'gift',field:'characterSingleSlots',amount:1});
 const gift=await coupon('GIFT');
 assert.equal(gift.amount,1);
 const batch=await Promise.all(Array.from({length:4},()=>coupon('GIFT',gift)));
 assert.equal(batch.filter(r=>r.error==='used').length,3);
 const check=async n=>{
  const {entitlements:e}=(await user.get()).data();
  assert.equal(e.characterSingleSlots,n);
  assert.equal(e.other,42);
 };
 await check(4);
 const c=await coupon('MANGO20');
 assert.equal(c.percent,20);
 assert.equal(c.productId,'character_slot_1');
 assert.equal(c.offerId,'mango-first-20');
 assert.equal(c.first,true);
 await mango.update({testers:[]});
 assert.equal((await coupon('MANGO20',c)).error,'closed');
 await mango.update({testers:[uid]});
 const both=await Promise.all([coupon('MANGO20',c),coupon('MANGO20',c)]);
 assert.equal(both.filter(r=>r.error==='busy').length,1);
 const order=both.find(r=>r.attempt);
 receipt={purchaseState:0,quantity:1,obfuscatedExternalAccountId:order.accountId,obfuscatedExternalProfileId:order.attempt};
 const purchase={packageName:'com.drawervillage.app',productId:c.productId,purchaseToken:randomUUID()};
 const pay=()=>post('/play-billing/verify',purchase);
 const pair=await Promise.all([pay(),pay()]);
 assert(pair.every(r=>r.verified));
 assert.equal(pair.filter(r=>r.alreadyApplied).length,1);
 await check(5);
 assert.equal((await coupon('MANGO20')).error,'used');
 const claimed=await db.doc('couponAccounts/'+uid+'/claims/MANGO20').get();
 assert.equal(claimed.data().productId,c.productId);
 // Disable the campaign mid-checkout and reject an expired quote without granting a gift.
 await db.doc('couponCampaigns/GIFT2').set({...config,kind:'gift',field:'characterSingleSlots',amount:2});
 const quote=await coupon('GIFT2');
 await db.doc('couponCampaigns/GIFT2').update({android:false});
 assert.equal((await coupon('GIFT2',quote)).error,'closed');
 await check(5);
 await foregroundCheckout({url,coupon,mango});
 console.log('PASS Firestore: tester-only ongoing offer, access revocation, parallel gifts, paid checkout lock, duplicate receipt, campaign shutdown, entitlement preservation');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{server.close();await db.terminate()});
