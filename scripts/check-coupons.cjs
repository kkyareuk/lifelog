const assert=require('node:assert/strict');
const {redeem,settle,normalize,terms}=require('../functions/coupons');
const {offerProof}=require('../functions/apple-billing');
const {readFileSync}=require('fs');
const window={android:true,ios:true,start:0,end:Date.now()+100000,live:true};
const rows=new Map([['users/a',{entitlements:{characterSingleSlots:2}}],['couponCampaigns/MANGO20',window]]);
function collection(path,filters=[]){
 return {path,filters,doc:id=>({path:path+'/'+id,collection:name=>collection(path+'/'+id+'/'+name)}),
 where:(k,op,v)=>collection(path,filters.concat([[k,v]])),limit:()=>collection(path,filters)};
}
const tx={
 get:async r=>({exists:rows.has(r.path),data:()=>structuredClone(rows.get(r.path)),empty:![...rows].some(([k,v])=>k.startsWith(r.path+'/')&&r.filters?.every(([key,val])=>v[key]===val))}),
 set:(r,data,opts)=>rows.set(r.path,opts?.merge?{entitlements:{...rows.get(r.path).entitlements,...data.entitlements}}:data),
 create:(r,v)=>{assert(!rows.has(r.path));rows.set(r.path,v)}
};
let queue=Promise.resolve();
const db={collection,runTransaction:f=>{const job=queue.then(()=>f(tx));queue=job.catch(()=>{});return job}};
const preview=(code=' mango20 ')=>redeem(db,'a',{code,action:'preview'},'android');
const claim=expected=>redeem(db,'a',{code:expected.code,action:'claim',expected},'android');
(async()=>{
 for(const bad of ['abc','a/bc','a'.repeat(33),null,{}])assert.throws(()=>normalize(bad));
 for(const patch of [{end:1},{android:false},{live:false},{start:window.end}])assert.throws(()=>terms('MANGO20',{...window,...patch},Date.now(),'android','a'));
 assert.equal(terms('MANGO20',{...window,live:false,testers:['a']},Date.now(),'ios','a').percent,20);
 for(const [k,v] of [['applePurchases/1',{environment:'Production'}],['playPurchases/1',{}],['paymentOrders/1',{status:'DONE'}]]){
  rows.set(k,{...v,uid:'a'});await assert.rejects(preview(),/paid/);rows.delete(k);
 }
 const ongoing={...window,openEnded:true,end:null};
 const future=window.end+365*86400000;
 const ongoingOffer=terms('MANGO20',ongoing,future,'android','a');
 assert.equal(ongoingOffer.percent,20);assert.equal(ongoingOffer.first,true);
 for(const patch of [{end:undefined},{end:window.end},{openEnded:false},{openEnded:'true'},{start:future+1},{android:false},{live:false}]){
  assert.throws(()=>terms('MANGO20',{...ongoing,...patch},future,'android','a'),/closed/);
 }
 assert.throws(()=>terms('GIFT',{...ongoing,kind:'gift',amount:1,field:'characterSingleSlots'},future,'android','a'),/closed/);
 rows.set('couponCampaigns/MANGO20',ongoing);
 const c=await preview();assert.equal(c.percent,20);
 await assert.rejects(claim({...c,percent:10}),/closed/);
 const attempts=await Promise.allSettled([claim(c),claim(c)]);
 assert.equal(attempts[1].reason.message,'busy');
 assert.equal((await preview()).percent,20);
 await settle(tx,db,'a',c.productId,attempts[0].value,'order1');
 await assert.rejects(preview(),/used/);
 rows.set('couponCampaigns/GIFT',{...window,kind:'gift',amount:1,field:'characterSingleSlots'});
 const gift=await preview('GIFT');
 await Promise.allSettled([claim(gift),claim(gift)]);
 assert.equal(rows.get('users/a').entitlements.characterSingleSlots,3);
 await assert.rejects(claim(gift),/used/);
 assert.throws(()=>terms('BAD1',{...window,kind:'gift',amount:1,field:'diamondPaid'},1,'android','a'));
 const service={environment:'Production',verifier:{verifyAndDecodeAppTransaction:async()=>({appTransactionId:'x',receiptType:'Production',bundleId:'com.drawervillage.app'})}};
 for(const [data,ok] of [[{},true],[{appTransactionId:'z'},false],[{offerType:1},false],[{appAccountToken:'other'},false]])assert.equal(await offerProof(service,{offerType:3,appTransactionId:'x',...data},'signed'),ok);
 const source=readFileSync('shop-coupons.js');
 const {copy,selectSale}=await import('data:text/javascript;base64,'+source.toString('base64'));
 assert(Object.values(copy).every(a=>a.length===3&&a.every(Boolean)));
 const offer={offerId:c.offerId,percent:20,currency:'KRW',micros:800,formattedPrice:'₩800'};
 const quote=patch=>selectSale({products:[{productId:c.productId,regularPaidOffer:true,priceCurrencyCode:'KRW',priceAmountMicros:1000,discounts:[{...offer,...patch}]}]},c);
 assert.equal(quote({}).sale.micros,800);
 for(const patch of [{micros:1000},{currency:'USD'},{offerId:'other'},{percent:10}])assert.throws(()=>quote(patch));
 console.log('PASS coupons, purchase history, concurrency, grants, Apple identity, quotes and '+Object.keys(copy).length+' KO/EN/JA strings');
})().catch(e=>{console.error(e);process.exitCode=1});
