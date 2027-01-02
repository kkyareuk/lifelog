package com.drawervillage.app;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.ConsumeParams;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.android.billingclient.api.UnfetchedProduct;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

@CapacitorPlugin(name = "PlayBilling")
public class PlayBillingPlugin extends Plugin implements PurchasesUpdatedListener {
    private BillingClient billingClient;
    private PluginCall pendingPurchaseCall;
    private String pendingProductId;
    private final Handler purchaseHandler = new Handler(Looper.getMainLooper());
    private Runnable preparationTimeout;

    /** Select a normal, immediate, positive-price purchase option deterministically. */
    private ProductDetails.OneTimePurchaseOfferDetails regularPaidOffer(ProductDetails details) {
        List<ProductDetails.OneTimePurchaseOfferDetails> offers = details.getOneTimePurchaseOfferDetailsList();
        if (offers == null || offers.isEmpty()) return null;
        ProductDetails.OneTimePurchaseOfferDetails selected = null;
        for (ProductDetails.OneTimePurchaseOfferDetails offer : offers) {
            if (offer.getPriceAmountMicros() <= 0) continue;
            if (offer.getOfferId() != null && !offer.getOfferId().trim().isEmpty()) continue;
            if (offer.getDiscountDisplayInfo() != null) continue;
            if (offer.getRentalDetails() != null || offer.getPreorderDetails() != null) continue;
            if (selected == null || offer.getPriceAmountMicros() > selected.getPriceAmountMicros()) selected = offer;
        }
        return selected;
    }

    private void clearPendingPurchase() {
        if (preparationTimeout != null) purchaseHandler.removeCallbacks(preparationTimeout);
        preparationTimeout = null;
        pendingPurchaseCall = null;
        pendingProductId = null;
    }

    private String billingError(String action, BillingResult result) {
        int code = result.getResponseCode();
        String reason;
        switch (code) {
            case BillingClient.BillingResponseCode.SERVICE_DISCONNECTED:
            case BillingClient.BillingResponseCode.SERVICE_UNAVAILABLE:
                reason = "결제 서비스가 잠시 연결되지 않았습니다.";
                break;
            case BillingClient.BillingResponseCode.BILLING_UNAVAILABLE:
                reason = "이 기기 또는 계정에서는 결제를 사용할 수 없습니다.";
                break;
            case BillingClient.BillingResponseCode.ITEM_UNAVAILABLE:
                reason = "이 상품은 현재 구매할 수 없습니다.";
                break;
            case BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED:
                reason = "처리되지 않은 기존 구매가 있습니다.";
                break;
            case BillingClient.BillingResponseCode.NETWORK_ERROR:
                reason = "인터넷 연결을 확인해 주세요.";
                break;
            case BillingClient.BillingResponseCode.DEVELOPER_ERROR:
                reason = "상품 설정을 확인하는 중 문제가 생겼습니다.";
                break;
            default:
                reason = "잠시 후 다시 시도해 주세요.";
        }
        return action + " " + reason + " (오류 " + code + ")";
    }

    private String unavailableProductMessage(List<UnfetchedProduct> products) {
        if (products == null || products.isEmpty()) return "상품 정보를 찾지 못했습니다.";
        int status = products.get(0).getStatusCode();
        if (status == UnfetchedProduct.StatusCode.PRODUCT_NOT_FOUND) {
            return "상품이 아직 판매 등록되지 않았거나 등록 내용이 반영 중입니다.";
        }
        if (status == UnfetchedProduct.StatusCode.NO_ELIGIBLE_OFFER) {
            return "이 계정에서 구매할 수 있는 가격 정보가 없습니다.";
        }
        if (status == UnfetchedProduct.StatusCode.INVALID_PRODUCT_ID_FORMAT) {
            return "상품 등록 정보가 올바르지 않습니다.";
        }
        return "상품 정보를 불러오지 못했습니다.";
    }

    @Override
    public void load() {
        billingClient = BillingClient.newBuilder(getContext())
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
            )
            .enableAutoServiceReconnection()
            .build();
    }

    private void withBilling(PluginCall call, Runnable action) {
        if (billingClient != null && billingClient.isReady()) {
            action.run();
            return;
        }
        billingClient.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(@NonNull BillingResult result) {
                if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) action.run();
                else {
                    if (pendingPurchaseCall == call) clearPendingPurchase();
                    call.reject(billingError("결제 서비스에 연결하지 못했습니다.", result), String.valueOf(result.getResponseCode()));
                }
            }

            @Override
            public void onBillingServiceDisconnected() {
                // enableAutoServiceReconnection()이 다음 요청에서 다시 연결합니다.
            }
        });
    }

    private List<QueryProductDetailsParams.Product> productQueries(JSArray ids) {
        List<QueryProductDetailsParams.Product> products = new ArrayList<>();
        if (ids == null) return products;
        try {
            for (Object value : ids.toList()) {
                String id = String.valueOf(value == null ? "" : value).trim();
                if (id.isEmpty()) continue;
                products.add(QueryProductDetailsParams.Product.newBuilder()
                    .setProductId(id)
                    .setProductType(BillingClient.ProductType.INAPP)
                    .build());
            }
        } catch (Exception error) {
            return Collections.emptyList();
        }
        return products;
    }

    private boolean validDiscount(ProductDetails.OneTimePurchaseOfferDetails sale,
                                  ProductDetails.OneTimePurchaseOfferDetails regular) {
        return regular != null && sale.getOfferId() != null && sale.getOfferToken() != null
            && !sale.getOfferToken().isEmpty() && sale.getPriceAmountMicros() > 0
            && sale.getPriceAmountMicros() < regular.getPriceAmountMicros()
            && sale.getPriceCurrencyCode().equals(regular.getPriceCurrencyCode())
            && java.util.Objects.equals(sale.getPurchaseOptionId(), regular.getPurchaseOptionId())
            && sale.getDiscountDisplayInfo() != null && sale.getDiscountDisplayInfo().getPercentageDiscount() != null;
    }

    private JSObject productJson(ProductDetails details) {
        JSObject value = new JSObject();
        value.put("productId", details.getProductId());
        value.put("title", details.getTitle());
        value.put("description", details.getDescription());
        ProductDetails.OneTimePurchaseOfferDetails offer = regularPaidOffer(details);
        if (offer != null) {
            value.put("formattedPrice", offer.getFormattedPrice());
            value.put("priceCurrencyCode", offer.getPriceCurrencyCode());
            value.put("priceAmountMicros", offer.getPriceAmountMicros());
            value.put("purchaseOptionId", offer.getPurchaseOptionId());
            value.put("regularPaidOffer", true);
            JSArray discounts = new JSArray();
            for (ProductDetails.OneTimePurchaseOfferDetails sale : details.getOneTimePurchaseOfferDetailsList()) {
                if (!validDiscount(sale, offer)) continue;
                JSObject item = new JSObject();
                item.put("offerId", sale.getOfferId());
                item.put("percent", sale.getDiscountDisplayInfo().getPercentageDiscount());
                item.put("formattedPrice", sale.getFormattedPrice());
                item.put("micros", sale.getPriceAmountMicros());
                item.put("currency", sale.getPriceCurrencyCode());
                discounts.put(item);
            }
            value.put("discounts", discounts);
        } else {
            value.put("regularPaidOffer", false);
        }
        return value;
    }

    private JSObject purchaseJson(Purchase purchase) {
        JSObject value = new JSObject();
        value.put("orderId", purchase.getOrderId());
        value.put("packageName", purchase.getPackageName());
        value.put("purchaseToken", purchase.getPurchaseToken());
        value.put("purchaseTime", purchase.getPurchaseTime());
        value.put("purchaseState", purchase.getPurchaseState());
        value.put("quantity", purchase.getQuantity());
        value.put("acknowledged", purchase.isAcknowledged());
        JSArray products = new JSArray();
        for (String product : purchase.getProducts()) products.put(product);
        value.put("products", products);
        return value;
    }

    @PluginMethod
    public void getProducts(PluginCall call) {
        List<QueryProductDetailsParams.Product> products = productQueries(call.getArray("productIds"));
        if (products.isEmpty()) {
            call.reject("조회할 Google Play 상품 ID가 없습니다.");
            return;
        }
        withBilling(call, () -> billingClient.queryProductDetailsAsync(
            QueryProductDetailsParams.newBuilder().setProductList(products).build(),
            (result, queryResult) -> {
                if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    call.reject(billingError("상품을 불러오지 못했습니다.", result), String.valueOf(result.getResponseCode()));
                    return;
                }
                JSArray values = new JSArray();
                for (ProductDetails details : queryResult.getProductDetailsList()) values.put(productJson(details));
                JSArray unavailable = new JSArray();
                for (UnfetchedProduct product : queryResult.getUnfetchedProductList()) {
                    JSObject value = new JSObject();
                    value.put("productId", product.getProductId());
                    value.put("statusCode", product.getStatusCode());
                    unavailable.put(value);
                }
                JSObject response = new JSObject();
                response.put("products", values);
                response.put("unavailableProducts", unavailable);
                call.resolve(response);
            }
        ));
    }

    @PluginMethod
    public void purchase(PluginCall call) {
        String productId = call.getString("productId", "").trim();
        if (productId.isEmpty()) {
            call.reject("구매할 Google Play 상품 ID가 없습니다.");
            return;
        }
        if (pendingPurchaseCall != null) {
            call.reject("이미 다른 결제를 진행하고 있습니다.", "PURCHASE_IN_PROGRESS");
            return;
        }
        pendingPurchaseCall = call;
        pendingProductId = productId;
        preparationTimeout = () -> {
            if (pendingPurchaseCall != call) return;
            clearPendingPurchase();
            call.reject("Google Play 결제창을 열지 못했습니다. 연결을 확인하고 다시 시도해 주세요.", "PREPARATION_TIMEOUT");
        };
        purchaseHandler.postDelayed(preparationTimeout, 25000);
        withBilling(call, () -> {
            if (pendingPurchaseCall != call) return;
            QueryProductDetailsParams.Product query = QueryProductDetailsParams.Product.newBuilder()
                .setProductId(productId)
                .setProductType(BillingClient.ProductType.INAPP)
                .build();
            billingClient.queryProductDetailsAsync(
                QueryProductDetailsParams.newBuilder().setProductList(Collections.singletonList(query)).build(),
                (result, queryResult) -> {
                    if (pendingPurchaseCall != call) return;
                    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        clearPendingPurchase();
                        call.reject(billingError("상품을 불러오지 못했습니다.", result), String.valueOf(result.getResponseCode()));
                        return;
                    }
                    if (queryResult.getProductDetailsList().isEmpty()) {
                        clearPendingPurchase();
                        call.reject(unavailableProductMessage(queryResult.getUnfetchedProductList()), "PRODUCT_UNAVAILABLE");
                        return;
                    }
                    ProductDetails details = queryResult.getProductDetailsList().get(0);
                    BillingFlowParams.ProductDetailsParams.Builder detailParams = BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details);
                    ProductDetails.OneTimePurchaseOfferDetails offer = regularPaidOffer(details);
                    if (offer == null) {
                        clearPendingPurchase();
                        call.reject("정상 유료 가격을 확인할 수 없어 결제를 시작하지 않았습니다. 앱을 업데이트하거나 고객센터에 문의해 주세요.", "NO_REGULAR_PAID_OFFER");
                        return;
                    }
                    BillingFlowParams.Builder flow = BillingFlowParams.newBuilder();
                    if (Boolean.TRUE.equals(call.getBoolean("discount", false))) {
                        ProductDetails.OneTimePurchaseOfferDetails selected = null;
                        for (ProductDetails.OneTimePurchaseOfferDetails sale : details.getOneTimePurchaseOfferDetailsList()) {
                            if (validDiscount(sale, offer) && sale.getOfferId().equals(call.getString("offerId"))
                                && sale.getDiscountDisplayInfo().getPercentageDiscount().equals(call.getInt("percent"))
                                && String.valueOf(sale.getPriceAmountMicros()).equals(call.getString("micros"))
                                && sale.getPriceCurrencyCode().equals(call.getString("currency"))) selected = sale;
                        }
                        if (selected == null || !call.getString("accountId","").matches("[a-f0-9]{64}")
                            || !call.getString("attempt","").matches("[a-f0-9-]{36}")) {
                            clearPendingPurchase();
                            call.reject("할인가를 확인할 수 없어요.", "OFFER_CHANGED");
                            return;
                        }
                        offer = selected;
                        flow.setObfuscatedAccountId(call.getString("accountId")).setObfuscatedProfileId(call.getString("attempt"));
                    }
                    if (offer.getOfferToken() != null) detailParams.setOfferToken(offer.getOfferToken());
                    Activity activity = getActivity();
                    if (activity == null || activity.isFinishing()) {
                        clearPendingPurchase();
                        call.reject("결제 화면을 열 수 없습니다. 앱을 다시 열어 주세요.", "ACTIVITY_UNAVAILABLE");
                        return;
                    }
                    activity.runOnUiThread(() -> {
                        if (pendingPurchaseCall != call) return;
                        // Only pre-launch work expires. Never unlock a live Google payment window.
                        if (preparationTimeout != null) purchaseHandler.removeCallbacks(preparationTimeout);
                        preparationTimeout = null;
                        try {
                        BillingResult launch = billingClient.launchBillingFlow(
                            activity,
                            flow
                                .setProductDetailsParamsList(Collections.singletonList(detailParams.build()))
                                .build()
                        );
                        if (launch.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                            clearPendingPurchase();
                            call.reject(billingError("결제창을 열지 못했습니다.", launch), String.valueOf(launch.getResponseCode()));
                        }
                        } catch (Exception error) {
                            clearPendingPurchase();
                            call.reject("Google Play 결제창을 열지 못했습니다.", "LAUNCH_FAILED");
                        }
                    });
                }
            );
        });
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult result, List<Purchase> purchases) {
        PluginCall call = pendingPurchaseCall;
        String requestedProductId = pendingProductId;
        // A pending order may complete long after the original call was settled.
        // Signal the WebView to query Play again without forwarding any receipt.
        if (call == null) {
            if (result.getResponseCode() == BillingClient.BillingResponseCode.OK && purchases != null) {
                for (Purchase candidate : purchases) {
                    if (candidate.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                        notifyListeners("purchasesUpdated", new JSObject());
                        break;
                    }
                }
            }
            return;
        }
        clearPendingPurchase();
        if (result.getResponseCode() == BillingClient.BillingResponseCode.USER_CANCELED) {
            call.reject("결제를 취소했습니다.", "USER_CANCELED");
            return;
        }
        if (result.getResponseCode() != BillingClient.BillingResponseCode.OK || purchases == null || purchases.isEmpty()) {
            call.reject(billingError("결제를 완료하지 못했습니다.", result), String.valueOf(result.getResponseCode()));
            return;
        }
        Purchase purchase = null;
        for (Purchase candidate : purchases) {
            if (requestedProductId != null && candidate.getProducts().contains(requestedProductId)) {
                purchase = candidate;
                break;
            }
        }
        if (purchase == null) {
            call.reject("구매한 상품 정보가 요청한 상품과 일치하지 않습니다.", "PRODUCT_MISMATCH");
            return;
        }
        // Let JS retain the initiating account for a pending purchase. It must
        // wait for a fresh PURCHASED result before sending it for verification.
        if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED
                && purchase.getPurchaseState() != Purchase.PurchaseState.PENDING) {
            call.reject("Google Play에서 완료된 구매로 확인되지 않았습니다.", "PURCHASE_NOT_COMPLETED");
            return;
        }
        if (!getContext().getPackageName().equals(purchase.getPackageName())) {
            call.reject("구매한 앱 정보가 일치하지 않습니다.", "PACKAGE_MISMATCH");
            return;
        }
        call.resolve(purchaseJson(purchase));
    }

    @PluginMethod
    public void restorePurchases(PluginCall call) {
        withBilling(call, () -> billingClient.queryPurchasesAsync(
            QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.INAPP).build(),
            (result, purchases) -> {
                if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    call.reject(billingError("구매 내역을 확인하지 못했습니다.", result), String.valueOf(result.getResponseCode()));
                    return;
                }
                JSArray values = new JSArray();
                for (Purchase purchase : purchases) values.put(purchaseJson(purchase));
                JSObject response = new JSObject();
                response.put("purchases", values);
                call.resolve(response);
            }
        ));
    }

    @PluginMethod
    public void finishPurchase(PluginCall call) {
        String purchaseToken = call.getString("purchaseToken", "").trim();
        boolean consumable = Boolean.TRUE.equals(call.getBoolean("consumable", true));
        if (purchaseToken.isEmpty()) {
            call.reject("구매 토큰이 없습니다.");
            return;
        }
        withBilling(call, () -> {
            if (consumable) {
                billingClient.consumeAsync(
                    ConsumeParams.newBuilder().setPurchaseToken(purchaseToken).build(),
                    (result, token) -> {
                        if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) call.resolve();
                        else call.reject("구매 소비 처리에 실패했습니다.", String.valueOf(result.getResponseCode()));
                    }
                );
            } else {
                billingClient.acknowledgePurchase(
                    AcknowledgePurchaseParams.newBuilder().setPurchaseToken(purchaseToken).build(),
                    result -> {
                        if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) call.resolve();
                        else call.reject("구매 확인 처리에 실패했습니다.", String.valueOf(result.getResponseCode()));
                    }
                );
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        clearPendingPurchase();
        if (billingClient != null) billingClient.endConnection();
    }
}
