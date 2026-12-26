const crypto=require("node:crypto");
const express=require("express");
const {onRequest}=require("firebase-functions/v2/https");
const {defineSecret}=require("firebase-functions/params");
const {initializeApp}=require("firebase-admin/app");
const {getAuth}=require("firebase-admin/auth");
const {FieldValue,getFirestore}=require("firebase-admin/firestore");
const {google}=require("googleapis");

initializeApp();
const db=getFirestore();
const app=express();
app.use(express.json({limit:"32kb"}));

const PACKAGE_NAME="com.drawervillage.app";
const PRODUCTS=new Set(["diamonds_100","character_slots_5","character_slot_1","town_slot_1","town_slots_5","storage_50mb","green_tea","ad_free"]);
const CONSUMABLE_PRODUCTS=new Set(["diamonds_100","character_slots_5","character_slot_1","town_slot_1","town_slots_5","green_tea"]);
const WEB_PRODUCTS=Object.freeze({
  character_slots_5:{name:"캐릭터 슬롯 5개 추가",amount:4800},
  diamonds_100:{name:"다이아 100개 충전",amount:1000},
  character_slot_1:{name:"캐릭터 슬롯 1개 추가",amount:1000},
  town_slots_5:{name:"마을 슬롯 5개 추가",amount:9300},
  town_slot_1:{name:"마을 슬롯 1개 추가",amount:1900},
  storage_50mb:{name:"사진 저장 공간 50MB 추가",amount:2900},
  green_tea:{name:"서랍마을 응원 선물",amount:3000}
});
const TOSS_MID="drawerq8ht";
const TOSS_SECRET_KEY=defineSecret("TOSS_SECRET_KEY");
const APPLE_IAP_PRIVATE_KEY=defineSecret("APPLE_IAP_PRIVATE_KEY");


function tossCredentials(){
  const secretKey=String(TOSS_SECRET_KEY.value()||"").trim();
  const match=secretKey.match(/^(test|live)_sk_/);
  if(!secretKey)throw Object.assign(new Error("결제 서버에 토스페이먼츠 시크릿 키가 없습니다."),{status:503,code:"TOSS_SECRET_MISSING"});
  if(!match)throw Object.assign(new Error("결제 서버 키 종류가 잘못되었습니다. live_ck가 아닌 live_sk로 시작하는 시크릿 키를 다시 등록해 주세요."),{status:503,code:"TOSS_SECRET_WRONG_TYPE"});
  return {secretKey,environment:match[1]};
}

app.use((request,response,next)=>{
  response.set("Access-Control-Allow-Origin",request.get("Origin")||"*");
  response.set("Vary","Origin");
  response.set("Access-Control-Allow-Headers","Authorization, Content-Type");
  response.set("Access-Control-Allow-Methods","POST, OPTIONS");
  if(request.method==="OPTIONS")return response.status(204).end();
  next();
});

async function signedInUser(request){
  const authorization=String(request.get("Authorization")||"");
  if(!authorization.startsWith("Bearer "))throw Object.assign(new Error("Google 로그인이 필요합니다."),{status:401});
  const identity=await getAuth().verifyIdToken(authorization.slice(7),true);
  if((await db.collection('deletedAccounts').doc(identity.uid).get()).exists)throw Object.assign(new Error('Account deletion in progress'),{status:403});
  return identity;
}

async function playPurchase(productId,purchaseToken){
  const auth=new google.auth.GoogleAuth({scopes:["https://www.googleapis.com/auth/androidpublisher"]});
  const publisher=google.androidpublisher({version:"v3",auth});
  const result=await publisher.purchases.products.get({
    packageName:PACKAGE_NAME,
    productId,
    token:purchaseToken
  });
  return result.data||{};
}

async function finishPlayPurchase(productId,purchaseToken,purchase){
  const auth=new google.auth.GoogleAuth({scopes:["https://www.googleapis.com/auth/androidpublisher"]});
  const publisher=google.androidpublisher({version:"v3",auth});
  if(CONSUMABLE_PRODUCTS.has(productId)){
    if(Number(purchase.consumptionState)!==1){
      await publisher.purchases.products.consume({
        packageName:PACKAGE_NAME,
        productId,
        token:purchaseToken
      });
    }
    return;
  }
  if(Number(purchase.acknowledgementState)!==1){
    await publisher.purchases.products.acknowledge({
      packageName:PACKAGE_NAME,
      productId,
      token:purchaseToken,
      requestBody:{}
    });
  }
}

function nextEntitlements(current,productId,quantity){
  const count=Math.max(1,Math.min(100,Number(quantity)||1));
  const purchases=Array.from(new Set([...(Array.isArray(current?.purchases)?current.purchases:[]),productId]));
  const next={...(current||{}),purchases};
  if(productId==="diamonds_100")next.diamondPaid=(Number(current?.diamondPaid)||0)+count*100;
  if(productId==="character_slot_1")next.characterSingleSlots=(Number(current?.characterSingleSlots)||0)+count;
  if(productId==="character_slots_5")next.characterSlotPacks=(Number(current?.characterSlotPacks ?? (current?.purchases||[]).filter(id=>id==="character_slots_5").length)||0)+count;
  if(productId==="town_slot_1"||productId==="town_slots_5")next.townSlotPacks=(Number(current?.townSlotPacks)||0)+count*(productId==="town_slots_5"?5:1);
  if(productId==="ad_free")next.adFree=true;
  if(productId==="storage_50mb")next.storage50=true;
  if(productId==="green_tea")next.teaSupportCount=(Number(current?.teaSupportCount)||0)+count;
  return next;
}

function webCart(rawItems){
  if(!Array.isArray(rawItems)||!rawItems.length||rawItems.length>Object.keys(WEB_PRODUCTS).length){
    throw Object.assign(new Error("장바구니 상품을 확인해 주세요."),{status:400});
  }
  const seen=new Set();
  return rawItems.map(raw=>{
    const packageId=String(raw?.packageId||"");
    const quantity=Number(raw?.quantity);
    const product=WEB_PRODUCTS[packageId];
    if(!product||seen.has(packageId))throw Object.assign(new Error("장바구니 상품을 확인해 주세요."),{status:400});
    if(!Number.isInteger(quantity)||quantity<1)throw Object.assign(new Error("장바구니 상품 수량을 확인해 주세요."),{status:400});
    if(!Number.isSafeInteger(quantity)||!Number.isSafeInteger(quantity*product.amount))throw Object.assign(Error("상품 수량을 확인해 주세요."),{status:400});
    if(packageId==="storage_50mb"&&quantity!==1){
      throw Object.assign(new Error("사진 저장 공간 상품은 한 번에 하나만 구매할 수 있습니다."),{status:400});
    }
    seen.add(packageId);
    return {packageId,quantity,name:product.name,unitAmount:product.amount};
  });
}

function orderSummary(items){
  const amount=items.reduce((sum,item)=>sum+item.unitAmount*item.quantity,0);
  const count=items.reduce((sum,item)=>sum+item.quantity,0);
  const first=items[0]?.name||"서랍마을 상품";
  return {amount,count,orderName:items.length===1&&items[0].quantity===1?first:`${first} 외 ${Math.max(1,count-1)}건`};
}

app.post("/payments/orders",async(request,response)=>{
  try{
    const identity=await signedInUser(request);
    const {environment}=tossCredentials();
    const items=webCart(request.body?.items);
    if(items.some(i=>["diamonds_100","character_slots_5","town_slots_5"].includes(i.packageId)))throw Object.assign(Error("판매하지 않는 상품입니다."),{status:400});
    const {amount,count,orderName}=orderSummary(items);
    if(!Number.isSafeInteger(amount)||amount<100)throw Object.assign(new Error("결제 금액을 확인해 주세요."),{status:400});
    const orderId=`dv_${Date.now()}_${crypto.randomBytes(8).toString("hex")}`;
    const customerKey=`DV_${crypto.createHash("sha256").update(identity.uid).digest("hex").slice(0,40)}`;
    const order={
      uid:identity.uid,
      orderId,
      amount,
      count,
      orderName:orderName.slice(0,100),
      items:items.map(({packageId,quantity,unitAmount})=>({packageId,quantity,unitAmount})),
      status:"CREATED",
      paymentEnvironment:environment,
      mid:TOSS_MID,
      createdAt:FieldValue.serverTimestamp(),
      updatedAt:FieldValue.serverTimestamp()
    };
    await db.collection("paymentOrders").doc(orderId).set(order);
    response.json({
      orderId,
      amount,
      orderName:order.orderName,
      customerKey,
      paymentEnvironment:environment,
      customerEmail:String(identity.email||"").slice(0,100),
      customerName:String(identity.name||"서랍마을 이용자").slice(0,100)
    });
  }catch(error){
    console.error("Toss order creation failed",error);
    response.status(Number(error.status)||500).json({message:Number(error.status)?error.message:"주문을 만들지 못했습니다."});
  }
});

app.post("/payments/confirm",async(request,response)=>{
  try{
    const identity=await signedInUser(request);
    const paymentKey=String(request.body?.paymentKey||"");
    const orderId=String(request.body?.orderId||"");
    const amount=Number(request.body?.amount);
    if(!paymentKey||paymentKey.length>200||!/^[A-Za-z0-9_-]{6,64}$/.test(orderId)||!Number.isInteger(amount)){
      throw Object.assign(new Error("결제 승인 정보가 올바르지 않습니다."),{status:400});
    }
    const orderRef=db.collection("paymentOrders").doc(orderId);
    const orderSnapshot=await orderRef.get();
    if(!orderSnapshot.exists)throw Object.assign(new Error("서버에 저장된 주문을 찾지 못했습니다."),{status:404});
    const order=orderSnapshot.data()||{};
    if(order.uid!==identity.uid)throw Object.assign(new Error("다른 계정의 주문은 승인할 수 없습니다."),{status:403});
    if(Number(order.amount)!==amount)throw Object.assign(new Error("주문금액이 달라 결제를 중단했습니다."),{status:409});
    if(order.status==="DONE")return response.json({approved:true,alreadyApplied:true,productName:order.orderName,message:"이미 완료된 구매입니다."});

    const {secretKey,environment}=tossCredentials();
    if(order.paymentEnvironment!==environment){
      throw Object.assign(new Error("주문을 만든 결제 환경과 현재 서버 키가 다릅니다. 주문을 다시 만들어 주세요."),{status:409});
    }
    const tossResponse=await fetch("https://api.tosspayments.com/v1/payments/confirm",{
      method:"POST",
      headers:{
        "Authorization":`Basic ${Buffer.from(`${secretKey}:`).toString("base64")}`,
        "Content-Type":"application/json",
        "Idempotency-Key":`drawer-village-${orderId}`
      },
      body:JSON.stringify({paymentKey,orderId,amount})
    });
    const payment=await tossResponse.json().catch(()=>({}));
    if(!tossResponse.ok){
      const tossError=Object.assign(new Error(payment.message||"토스페이먼츠 결제 승인에 실패했습니다."),{status:400});
      tossError.code=payment.code||"TOSS_CONFIRM_FAILED";
      throw tossError;
    }
    if(payment.orderId!==orderId||Number(payment.totalAmount)!==amount||payment.status!=="DONE"){
      throw Object.assign(new Error("승인된 결제 정보가 저장된 주문과 일치하지 않습니다."),{status:409});
    }
    let alreadyApplied=false;
    await db.runTransaction(async transaction=>{
      const [freshOrder,user]=await Promise.all([transaction.get(orderRef),transaction.get(db.collection("users").doc(identity.uid))]);
      const currentOrder=freshOrder.data()||{};
      if(currentOrder.status==="DONE"){alreadyApplied=true;return}
      let entitlements=user.data()?.entitlements||{};
      for(const item of currentOrder.items||[])entitlements=nextEntitlements(entitlements,item.packageId,item.quantity);
      transaction.set(db.collection("users").doc(identity.uid),{entitlements,updatedAt:FieldValue.serverTimestamp()},{merge:true});
      transaction.set(orderRef,{
        status:"DONE",
        paymentKeyHash:crypto.createHash("sha256").update(paymentKey).digest("hex"),
        method:payment.method||"",
        approvedAt:payment.approvedAt||"",
        receiptUrl:payment.receipt?.url||"",
        updatedAt:FieldValue.serverTimestamp()
      },{merge:true});
    });
    response.json({approved:true,alreadyApplied,productName:order.orderName,message:alreadyApplied?"이미 완료된 구매입니다.":`${order.orderName} 구매가 계정에 적용됐습니다.`});
  }catch(error){
    console.error("Toss payment confirmation failed",error);
    response.status(Number(error.status)||500).json({code:error.code||"PAYMENT_CONFIRM_FAILED",message:Number(error.status)?error.message:"결제를 승인하지 못했습니다."});
  }
});

function playVerificationMessage(error){
  const message=String(error?.message||"");
  if(/androidpublisher\.googleapis\.com/i.test(message)&&/not been used|disabled/i.test(message)){
    return "Google Play 구매 확인 기능을 연결하는 중입니다. 잠시 후 상점 아래의 ‘구매 내역 확인’을 다시 눌러 주세요.";
  }
  if(Number(error?.status)===403||Number(error?.code)===403||/insufficient permissions|permission[_ -]?denied|not authorized|forbidden/i.test(message)){
    return "Google Play 구매 확인 권한이 아직 연결되지 않았습니다. Play Console에서 결제 확인용 서비스 계정 권한을 저장한 뒤 ‘구매 내역 확인’을 눌러 주세요. 같은 상품을 다시 결제하지 마세요.";
  }
  return Number(error?.status)?message:"Google Play 구매를 확인하지 못했습니다. 잠시 후 ‘구매 내역 확인’을 다시 눌러 주세요.";
}

app.post("/play-billing/verify",async(request,response)=>{
  try{
    const identity=await signedInUser(request);
    const packageName=String(request.body?.packageName||"");
    const productId=String(request.body?.productId||"");
    const purchaseToken=String(request.body?.purchaseToken||"");
    if(packageName!==PACKAGE_NAME)throw Object.assign(new Error("앱 패키지 정보가 일치하지 않습니다."),{status:400});
    if(!PRODUCTS.has(productId))throw Object.assign(new Error("등록되지 않은 상품입니다."),{status:400});
    if(!purchaseToken||purchaseToken.length>4096)throw Object.assign(new Error("구매 토큰이 올바르지 않습니다."),{status:400});

    const purchase=await playPurchase(productId,purchaseToken);
    if(purchase.obfuscatedExternalAccountId && purchase.obfuscatedExternalAccountId!==require('./coupons').accountId(identity.uid))
      throw Object.assign(new Error('구매 계정이 일치하지 않습니다.'),{status:409});
    if(Number(purchase.purchaseState)!==0)throw Object.assign(new Error("Google Play에서 완료된 구매가 아닙니다."),{status:409});
    if(request.body?.orderId&&purchase.orderId&&request.body.orderId!==purchase.orderId){
      throw Object.assign(new Error("주문번호가 일치하지 않습니다."),{status:409});
    }
    const quantity=Math.max(1,Number(purchase.quantity)||1);
    const receiptId=crypto.createHash("sha256").update(`${PACKAGE_NAME}:${productId}:${purchaseToken}`).digest("hex");
    const receiptRef=db.collection("playPurchases").doc(receiptId);
    const userRef=db.collection("users").doc(identity.uid);
    let alreadyApplied=false;

    await db.runTransaction(async transaction=>{
      const [receipt,user]=await Promise.all([
        transaction.get(receiptRef),
        transaction.get(userRef)
      ]);
      if(receipt.exists){
        const saved=receipt.data()||{};
        if(saved.uid!==identity.uid||saved.productId!==productId){
          throw Object.assign(new Error("이미 다른 계정에서 처리된 구매입니다."),{status:409});
        }
        if(saved.revoked)throw Object.assign(new Error("취소되거나 환불된 구매입니다."),{status:409});
        alreadyApplied=true;
        return;
      }
      if(purchase.obfuscatedExternalProfileId){
        await require('./coupons').settle(transaction,db,identity.uid,productId,{attempt:purchase.obfuscatedExternalProfileId},receiptId);
      }
      transaction.set(receiptRef,{
        uid:identity.uid,
        productId,
        packageName:PACKAGE_NAME,
        orderId:purchase.orderId||String(request.body?.orderId||""),
        quantity,
        purchaseTimeMillis:Number(purchase.purchaseTimeMillis)||0,
        createdAt:FieldValue.serverTimestamp()
      });
      transaction.set(userRef,{
        entitlements:nextEntitlements(user.data()?.entitlements,productId,quantity),
        updatedAt:FieldValue.serverTimestamp()
      },{merge:true});
    });

    // 상품 지급이 DB에 확정된 뒤 서버에서 즉시 소비/확인합니다. 응답이 끊겨도
    // 같은 구매 토큰으로 재요청하면 위 트랜잭션은 중복 지급하지 않고 이 단계만 재시도합니다.
    await finishPlayPurchase(productId,purchaseToken,purchase);

    response.json({verified:true,entitlementApplied:true,purchaseFinished:true,alreadyApplied,productId,quantity});
  }catch(error){
    console.error("Play Billing verification failed",error);
    response.status(Number(error.status)||500).json({
      verified:false,
      entitlementApplied:false,
      message:playVerificationMessage(error)
    });
  }
});

const appleApp=express();
appleApp.use(express.json({limit:"32kb"}));
appleApp.use((req,res,next)=>{res.set("Access-Control-Allow-Origin",req.get("Origin")||"*");res.set("Vary","Origin");res.set("Access-Control-Allow-Headers","Authorization, Content-Type");res.set("Access-Control-Allow-Methods","POST, OPTIONS");if(req.method==="OPTIONS")return res.status(204).end();next()});
require('./apple-billing').installAppleBilling(appleApp,{db,signedInUser,nextEntitlements,serverTimestamp:()=>FieldValue.serverTimestamp(),privateKey:()=>APPLE_IAP_PRIVATE_KEY.value()});

const couponApp=express();
couponApp.use(express.json({limit:'2kb'}));
for(const platform of ['ios','android']){
 const router=express.Router();
 require('./coupons').install(router,platform,{db,signedInUser});
 couponApp.use('/'+platform,router);
}
exports.couponApi=onRequest({region:'asia-northeast3',cors:true,timeoutSeconds:20,maxInstances:3},couponApp);
app.use('/supporter',require('./supporter-requests')({db,signedInUser}));
exports.api=onRequest({region:"asia-northeast3",timeoutSeconds:30,memory:"256MiB",secrets:[TOSS_SECRET_KEY]},app);

exports.appleBillingApi=onRequest({region:"asia-northeast3",timeoutSeconds:30,memory:"256MiB",secrets:[APPLE_IAP_PRIVATE_KEY]},appleApp);

const sharedApp=express();
sharedApp.use(express.json({limit:'2mb'}));
sharedApp.use((req,res,next)=>{res.set('Access-Control-Allow-Origin','*');res.set('Access-Control-Allow-Headers','Authorization, Content-Type');res.set('Access-Control-Allow-Methods','POST, OPTIONS');if(req.method==='OPTIONS')return res.status(204).end();next()});
let sharedEngine;
const sharedService=require('./shared-town').createSharedTownService({db,engine:async()=>{sharedEngine??=import('./runtime/server-life.mjs');return (await sharedEngine).advanceSharedLife}});
const relationService=require('./shared-relations').createService({db,engine:async()=>{sharedEngine??=import('./runtime/server-life.mjs');return (await sharedEngine).advanceSharedLife}});
Object.assign(sharedService,{walletSharing:require("./wallet-sharing")({db}),careerWorld:require("./career-world")({db}),characterMoney:require("./character-money")({db})},relationService,require('./mail-targets')({db}),require('./character-codes')({db}),require('./world-packages')({db}),{joinGroup:require('./join-group')({db}),removeMember:require('./remove-member')({db}),deleteGroup:require('./delete-group')({db}),createResident:require('./create-resident')({db}),saveResident:require('./save-resident')({db}),readSlotUsage:require('./account-slots').read(db),readMailbox:require('./account-mailbox')({db}),deleteMail:require('./delete-mail')({db})});
Object.assign(sharedService,require('./user-safety').createSafety({db}),require('./player-friends')({db}));
Object.assign(sharedService,require('./court-service')({db}),require('./court-ranks')({db}));
for(const action of ['saveCourtRank','requestCourtRank','respondCourtRank','readCourt','saveCourtTheme','saveCourtProfile','saveCourtDistance','walletSharing','characterMoney','careerWorld','readFriends','findFriend','requestFriend','respondFriend','deleteMail','joinGroup','readSafety','setUserBlock','reportContent','publishWorldCode','readWorldCode','revokeWorldCode','migrateTown','removeMember','deleteGroup','createResident','saveResident','readSlotUsage','readMailTargets','readMoveCandidates','saveMemberGroups','readMailbox','publishCharacterCode','readCharacterCode','revokeCharacterCode','advance','saveGroupPresentation','saveBuilding','saveTownEdit','saveTown','saveHomePlacement','saveHomeLayout','saveHomeMember','saveDecoration','publishCatalog','saveCatalogItem','respondMailGift','sendMail','requestResidence','deleteRelationship','propose','respond','saveView','registerDevice','unregisterDevice'])sharedApp.post('/'+action,async(req,res)=>{
  try{const identity=await signedInUser(req);res.json(await sharedService[action](identity.uid,req.body||{}))}
  catch(error){const status=Number(error.status);res.status(status>=400&&status<600?status:503).json({message:error.status?error.message:'groups/server-error'})}
});
const noticeAdmin=require('./notice-admin').createService({db});
for(const action of ['list','save','publish'])sharedApp.post('/notice-admin/'+action,async(req,res)=>{try{const identity=await signedInUser(req);res.json(await noticeAdmin[action](identity,req.body||{}))}catch(e){res.status(e.status||503).json({message:e.status?e.message:'처리하지 못했어요. 다시 시도해 주세요.'})}});
exports.sharedTownApi=onRequest({region:'asia-northeast3',timeoutSeconds:60,memory:'512MiB',maxInstances:4,concurrency:4},sharedApp);

exports.relationshipNotification=require('./shared-notifications')({db});
exports.moderationReportEmail=require('./moderation-email-trigger');

// Expired mail is hidden immediately by clients and removed daily on the server.
exports.expireVillageMail=require('firebase-functions/v2/scheduler').onSchedule({schedule:'0 3 * * *',timeZone:'Asia/Seoul',region:'asia-northeast3',timeoutSeconds:540,memory:'256MiB'},async()=>{
  const pendingGroups=await db.collection('deletedGroups').where('completedAt','==',0).limit(10).get();
  for(const item of pendingGroups.docs)await require('./delete-group')({db})(item.data().ownerUid,{groupId:item.id,confirm:true});
 // User mail, proposals and dispatch receipts are retained without age expiry.
 const {deleteExpired}=require('./mail-retention');const cutoff=Date.now()-30*86400000;
 await deleteExpired(db.collection('notificationOutbox'),cutoff);
 await deleteExpired(db.collection('diamondAdTickets'),Date.now()-2*86400000);
});

const accountApp=express();
accountApp.use(express.json({limit:'2kb'}));
accountApp.use((req,res,next)=>{res.set('Access-Control-Allow-Origin','*');res.set('Access-Control-Allow-Headers','Authorization, Content-Type');res.set('Access-Control-Allow-Methods','POST, OPTIONS');if(req.method==='OPTIONS')return res.status(204).end();next()});
const deletionService=require('./account-deletion').createAccountDeletion({db,auth:getAuth(),bucket:require('firebase-admin/storage').getStorage().bucket('lifelog-98fff.firebasestorage.app')});
for(const action of ['preview','delete'])accountApp.post('/'+action,async(req,res)=>{
 try{const token=String(req.get('Authorization')||'').replace(/^Bearer /,'');const identity=await getAuth().verifyIdToken(token,true);res.json(action==='preview'?await deletionService.preview(identity.uid):await deletionService.remove(identity,req.body||{}))}
 catch(error){res.status(error.status||401).json({code:error.status?error.message:'account-deletion-failed'})}
});
const imageDeletionService=require('./image-deletion').createImageDeletion({db,bucket:require('firebase-admin/storage').getStorage().bucket('lifelog-98fff.firebasestorage.app')});
for(const action of ['preview','delete'])accountApp.post('/images/'+action,async(req,res)=>{try{const identity=await signedInUser(req);res.json(action==='preview'?await imageDeletionService.preview(identity.uid):await imageDeletionService.remove(identity,req.body||{}))}catch(error){res.status(error.status||500).json({code:error.status?error.message:'image-deletion-failed'})}});
exports.accountDeletionApi=onRequest({region:'asia-northeast3',timeoutSeconds:540,memory:'512MiB',maxInstances:2,concurrency:1},accountApp);

exports.diamondWalletApi=onRequest({region:"asia-northeast3",timeoutSeconds:30,memory:"256MiB"},require("./diamond-api")({db,signedInUser}));

app.post('/payments/diamond-refund',async(req,res)=>{
 try{const orderId=String(req.body?.data?.orderId||'');if(!/^dv_[0-9]+_[a-f0-9]{16}$/.test(orderId))return res.sendStatus(400);const {secretKey}=tossCredentials();const response=await fetch('https://api.tosspayments.com/v1/payments/orders/'+orderId,{headers:{Authorization:'Basic '+Buffer.from(secretKey+':').toString('base64')},signal:AbortSignal.timeout(15000)});if(!response.ok)return res.sendStatus(503);await require('./diamond-refunds').tossRefund(db,orderId,await response.json());res.json({received:true})}catch{res.sendStatus(503)}
});
exports.reconcileDiamondPlayRefunds=require('firebase-functions/v2/scheduler').onSchedule({schedule:'every 60 minutes',region:'asia-northeast3',timeoutSeconds:540,memory:'256MiB'},async()=>{
 const publisher=google.androidpublisher({version:'v3',auth:new google.auth.GoogleAuth({scopes:['https://www.googleapis.com/auth/androidpublisher']})});let token;
 do{const result=await publisher.purchases.voidedpurchases.list({packageName:PACKAGE_NAME,startTime:String(Date.now()-29*86400000),includeQuantityBasedPartialRefund:true,token,maxResults:1000});for(const item of result.data.voidedPurchases||[])await require('./diamond-refunds').playRefund(db,item);token=result.data.tokenPagination?.nextPageToken}while(token);
});

exports.playerFeedbackApi=require("./player-feedback-trigger").api;
exports.playerFeedbackEmail=require("./player-feedback-trigger").email;
exports.questionFeedbackWeekly=require("./question-feedback-weekly").weekly;

// Existing clients already consume the same server-owned entitlement field.
// Retries and overlap with the one-off apology grant cannot add a second slot.
exports.initializeTownSlots=require('firebase-functions/v1').region('asia-northeast3').runWith({failurePolicy:true,timeoutSeconds:60,memory:'256MB',maxInstances:3}).auth.user().onCreate(user=>require('./registration-town-slot').grant(db,user.uid));
