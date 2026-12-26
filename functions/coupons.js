const {createHash,randomUUID}=require('node:crypto');
const accountId=uid=>createHash('sha256').update('drawer-play-v1:'+uid).digest('hex');
const fail=code=>{throw Object.assign(new Error(code),{status:409,code})};
const campaigns=Object.freeze({
 MANGO20:{kind:'discount',productId:'character_slot_1',percent:20,first:true,offerId:'mango-first-20',appleOffer:'MANGO20'}
});
function normalize(input){
 const code=typeof input==='string'?input.trim().toUpperCase():'';
 if(!/^[A-Z0-9-]{4,32}$/.test(code))fail('invalid');
 return code;
}
function terms(code,doc,now,platform,uid){
 if(!doc)fail(campaigns[code]?'closed':'invalid');
 if(doc[platform]!==true||!Number.isSafeInteger(doc.start)||now<doc.start)fail('closed');
 // Only an explicit, unambiguous opt-in can remove the end date for this first-purchase offer.
 if(doc.openEnded===true){
  if(code!=='MANGO20'||doc.end!==null)fail('closed');
 }else if(!Number.isSafeInteger(doc.end)||now>=doc.end)fail('closed');
 if(doc.live!==true&&!(Array.isArray(doc.testers)&&doc.testers.includes(uid)))fail('closed');
 const c=campaigns[code]||doc;
 if(platform==='android'&&c.kind==='gift'&&['characterSingleSlots','townSlotPacks','diamondBonus'].includes(c.field)&&Number.isSafeInteger(c.amount)&&c.amount>=1&&c.amount<=100)
  return {kind:'gift',field:c.field,amount:c.amount};
 if(c.kind==='discount'&&['character_slot_1','town_slot_1'].includes(c.productId)&&Number.isInteger(c.percent)&&c.percent>0&&c.percent<100&&
    /^[a-z][a-z0-9-]{0,61}$/.test(c.offerId||'')&&(platform!=='ios'||c.appleOffer===code))
  return {kind:'discount',productId:c.productId,percent:c.percent,offerId:c.offerId,first:c.first===true};
 fail('closed');
}
async function hasPaid(tx,db,uid,ent){
 if(ent.purchases?.length)return true;
 const query=name=>db.collection(name).where('uid','==',uid);
 const [play,apple,web]=await Promise.all([
  tx.get(query('playPurchases').limit(1)),
  tx.get(query('applePurchases').where('environment','==','Production').limit(1)),
  tx.get(query('paymentOrders').where('status','==','DONE').limit(1))
 ]);
 return !play.empty||!apple.empty||!web.empty;
}
async function redeem(db,uid,body,platform){
 const code=normalize(body.code), action=body.action;
 if(!['preview','claim'].includes(action))fail('invalid');
 const user=db.collection('users').doc(uid);
 const ref=db.collection('couponAccounts').doc(uid);
 const used=ref.collection('claims').doc(code);
 return db.runTransaction(async tx=>{
  const [config,snapshot,claim,lock,deleted]=await Promise.all([
   tx.get(db.collection('couponCampaigns').doc(code)),tx.get(user),tx.get(used),tx.get(ref),tx.get(db.collection('deletedAccounts').doc(uid))
  ]);
  const now=Date.now();
  if(deleted.exists||!snapshot.exists)fail('login');
  const c=terms(code,config.data(),now,platform,uid);
  if(claim.exists)fail('used');
  const ent=snapshot.data().entitlements||{};
  if(c.first&&await hasPaid(tx,db,uid,ent))fail('paid');
  const result={...c,code};
  if(action==='preview')return result;
  if(Object.keys(result).some(k=>body.expected?.[k]!==result[k]))fail('closed');
  if(c.kind==='gift'){
   const count=Number(ent[c.field]||0)+c.amount;
   if(!Number.isSafeInteger(count))fail('closed');
   tx.set(user,{entitlements:{[c.field]:count}},{merge:true});
   tx.create(used,{...result,at:now});
   return result;
  }
  // Serialize checkout across devices. A cancelled attempt expires without consuming the coupon.
  if(lock.data()?.until>now)fail('busy');
  const attempt=randomUUID();
  tx.set(ref,{...result,attempt,platform,at:now,until:now+300000});
  tx.create(ref.collection('attempts').doc(attempt),{code,platform,productId:c.productId,at:now});
  return {...result,attempt,accountId:accountId(uid)};
 });
}
function install(app,platform,{db,signedInUser}){
 app.post('/coupons',async(req,res)=>{
  try{
   const identity=await signedInUser(req);
   if(identity.firebase?.sign_in_provider==='anonymous')fail('login');
   res.set('Cache-Control','no-store').json(await redeem(db,identity.uid,req.body||{},platform));
  }catch(e){
   res.status(e.status===409?409:e.status===401?401:503).json({error:e.status===409?e.code:e.status===401?'login':'offline'});
  }
 });
}
async function settle(tx,db,uid,productId,{attempt,appleOffer},receiptId){
 const ref=db.collection('couponAccounts').doc(uid);
 let code;
 if(attempt&&/^[a-f0-9-]{36}$/.test(attempt)){
  const record=(await tx.get(ref.collection('attempts').doc(attempt))).data();
  if(record?.platform==='android'&&record.productId===productId)code=record.code;
 }else if(appleOffer&&/^[A-Z0-9-]{4,32}$/.test(appleOffer))code=appleOffer;
 if(!code)return;
 const claim=ref.collection('claims').doc(code);
 if(!(await tx.get(claim)).exists)tx.create(claim,{receiptId,productId,at:Date.now()});
}
module.exports={settle,install,redeem,terms,accountId,normalize,campaigns};
