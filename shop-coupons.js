export const copy={
 title:['쿠폰 등록','Redeem a coupon','クーポンを使う'],
 code:['쿠폰 코드','Coupon code','クーポンコード'],
 check:['확인','Check','確認'],
 wait:['확인 중…','Checking…','確認中…'],
 login:['로그인 후 다시 시도해 주세요.','Sign in and try again.','ログインしてからお試しください。'],
 invalid:['코드를 다시 확인해 주세요.','Check your code.','コードをご確認ください。'],
 used:['이미 사용한 쿠폰이에요.','Already redeemed.','使用済みです。'],
 paid:['첫 결제 전용 쿠폰이에요.','Only available before your first purchase.','初回購入限定です。'],
 closed:['지금은 사용할 수 없는 쿠폰이에요.','This coupon is unavailable right now.','現在このクーポンは利用できません。'],
 offline:['쿠폰을 확인하지 못했어요. 잠시 후 다시 시도해 주세요.','Could not check the coupon. Try again later.','確認できませんでした。しばらくしてからお試しください。'],
 busy:['진행 중인 결제를 확인해 주세요. 취소했다면 5분 후 다시 시도해 주세요.','Check your pending payment. If cancelled, retry in 5 minutes.','決済状況をご確認ください。キャンセルした場合は5分後にお試しください。'],
 gift:['선물 받기','Claim gift','受け取る'],
 done:['선물을 받았어요.','Gift received.','受け取りました。'],
 pay:['할인가로 구매','Buy at discounted price','割引価格で購入'],
 apple:['App Store에 코드를 입력하고 결제 금액을 확인해 주세요.','Enter the code in the App Store and check the final price.','App Storeでコードを入力し、金額をご確認ください。'],
 redeem:['App Store 열기','Open App Store','App Storeを開く'],
 first:['첫 결제 한정','First purchase only','初回購入限定'],
 character_slot_1:['캐릭터 슬롯 1칸','One character slot','キャラクター枠1つ'],
 town_slot_1:['마을 슬롯 1칸','One village slot','村の枠1つ'],
 characterSingleSlots:['캐릭터 슬롯','Character slots','キャラクター枠'],
 townSlotPacks:['마을 슬롯','Village slots','村の枠'],
 diamondBonus:['보너스 다이아','Bonus diamonds','ボーナスダイヤ'],
 retry:['구매 내역을 다시 확인하고 있어요. 이미 결제했다면 다시 구매하지 마세요.','We’re checking your purchases. If you already paid, please don’t pay again.','購入履歴を再確認しています。お支払い済みの場合は再購入しないでください。'],
 verify:['결제 여부는 구매 내역에서 확인해 주세요.','Check your purchase history for payment status.','決済状況は購入履歴でご確認ください。'],
 success:['구매가 완료됐어요.','Purchase complete.','購入が完了しました。']
};
export function selectSale(data,c){
 const product=data?.products?.find(p=>p.productId===c.productId&&p.regularPaidOffer);
 const sale=product?.discounts?.find(s=>s.offerId===c.offerId&&s.percent===c.percent&&s.currency===product.priceCurrencyCode&&s.micros>0&&s.micros<product.priceAmountMicros&&s.formattedPrice);
 if(!sale)throw Error('closed');
 return {sale,regular:product.formattedPrice};
}
export function mountCoupons(host,language,toast){
 const platform=window.Capacitor?.getPlatform?.();
 if(!['ios','android'].includes(platform))return;
 // Only expose the Apple entry point once its StoreKit offer is available.
 if(platform==='ios'&&window.PARALLEL_CITY_CONFIG?.appleCouponsEnabled!==true)return;
 const ios=platform==='ios', text=k=>(copy[k]||copy.offline)[{en:1,ja:2}[language]||0];
 host.innerHTML='<details><summary>'+text('title')+'</summary><form><input maxlength="32" required autocomplete="off" autocapitalize="characters" placeholder="'+text('code')+'" aria-label="'+text('code')+'"><button>'+text('check')+'</button></form><p role="status"></p><button type="button" hidden></button></details>';
 const input=host.querySelector('input'),status=host.querySelector('p'),form=host.querySelector('form'),apply=host.querySelector('button[type=button]');
 const uid=()=>window.ParallelCityAuth?.getInfo?.().user?.uid;
 let pending=false;
 input.oninput=()=>{apply.hidden=true;status.textContent=''};
 async function run(fn){
  if(pending)return;
  pending=true;apply.hidden=true;input.disabled=form.querySelector('button').disabled=true;
  status.textContent=text('wait');
  try{await fn()}catch(e){status.textContent=text(Object.hasOwn(copy,e.message)?e.message:'offline')}
  finally{pending=false;input.disabled=form.querySelector('button').disabled=false}
 }
 form.onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
   const owner=uid(),code=input.value.trim().toUpperCase(),billing=window.DrawerVillagePlayBilling;
   if(!owner)throw Error('login');
   if(!/^[A-Z0-9-]{4,32}$/.test(code))throw Error('invalid');
   const backend=window.PARALLEL_CITY_CONFIG?.couponUrl;
   if(!backend||billing?.couponVersion!==1||!billing.enabled())throw Error('closed');
   async function request(action,expected){
    const token=await window.ParallelCityAuth.getIdToken();
    if(!token||uid()!==owner)throw Error('login');
    const response=await fetch(backend+'/'+platform+'/coupons',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({code,action,expected}),signal:AbortSignal.timeout(15000)});
    const data=await response.json();
    if(uid()!==owner)throw Error('login');
    if(!response.ok||data.code!==code)throw Error(data.error||'offline');
    return data;
   }
   const c=await request('preview'), gift=c.kind==='gift';
   const quote=gift||ios?null:selectSale(await billing.loadProducts(),c);
   status.textContent=gift?text(c.field)+' × '+c.amount:[text(c.productId),c.first?text('first'):'','−'+c.percent+'%',ios?text('apple'):quote.regular+' → '+quote.sale.formattedPrice].filter(Boolean).join(' · ');
   apply.textContent=text(gift?'gift':ios?'redeem':'pay');
   apply.hidden=false;
   apply.onclick=()=>run(async()=>{
    const authorize=async()=>{
     if(!host.isConnected||uid()!==owner)throw Error('login');
     const next=await request('claim',c);
     if((!gift&&!host.isConnected)||Object.keys(c).some(k=>c[k]!==next[k]))throw Error('closed');
     return next;
    };
    let message='verify';
    if(gift){
     await authorize();
     await Promise.resolve(window.ParallelCityAuth.refreshEntitlements?.()).catch(()=>{});
     message='done';
    }else{
     try{
      if(ios)await billing.redeemOffer(authorize);
      else{
       const result=await billing.purchase(c.productId,async()=>({...await authorize(),micros:String(quote.sale.micros),currency:quote.sale.currency}));
       if(result&&!result.restored&&!result.accessPending)message='success';
      }
     }catch(e){
      if(Object.hasOwn(copy,e.message))throw e;
      if(!ios&&(e?.code==='PURCHASE_PENDING'||e?.verificationPending))message='retry';
     }
    }
    status.textContent=text(message);
    toast(text(message));
   });
  });
 };
}
