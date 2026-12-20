package com.hgad.glassorders;

import android.content.Context;
import android.print.PrintAttributes;
import android.print.PrintJob;
import android.print.PrintManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GlassPrint")
public class GlassPrintPlugin extends Plugin {
    private WebView activeView;
    private PrintJob activeJob;

    @PluginMethod
    public void open(PluginCall call) {
        String html = call.getString("html", "");
        if (html.isEmpty() || html.length() > 12_000_000) {
            call.reject("GLASS_PRINT_INVALID_DOCUMENT");
            return;
        }
        final String requestedName = call.getString("name", "Y.D Glass");
        final String name = requestedName.substring(0, Math.min(requestedName.length(), 100));
        getActivity().runOnUiThread(() -> {
            if (activeView != null) {
                if (activeJob == null || !(activeJob.isCompleted() || activeJob.isCancelled() || activeJob.isFailed())) {
                    call.reject("GLASS_PRINT_BUSY");
                    return;
                }
                clearView();
            }
            PrintManager manager = (PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
            if (manager == null || getActivity().isFinishing()) {
                call.reject("GLASS_PRINT_UNAVAILABLE");
                return;
            }
            WebView view = new WebView(getActivity());
            activeView = view;
            view.getSettings().setJavaScriptEnabled(false);
            view.getSettings().setBlockNetworkLoads(true);
            view.getSettings().setAllowFileAccess(false);
            view.getSettings().setAllowContentAccess(false);
            view.setWebViewClient(new WebViewClient() {
                @Override public boolean shouldOverrideUrlLoading(WebView webView, WebResourceRequest request) { return true; }

                @Override public void onPageFinished(WebView webView, String url) {
                    if (activeView != webView || activeJob != null) return;
                    try {
                        PrintAttributes.Builder attributes = new PrintAttributes.Builder();
                        Double width = call.getDouble("widthMm");
                        Double height = call.getDouble("heightMm");
                        if (width != null && height != null && width >= 25 && height >= 12 && width <= 500 && height <= 500) {
                            attributes.setMediaSize(new PrintAttributes.MediaSize("GLASS_LABEL", "Glass label",
                                (int) Math.round(width * 1000 / 25.4), (int) Math.round(height * 1000 / 25.4)));
                            attributes.setMinMargins(PrintAttributes.Margins.NO_MARGINS);
                        }
                        activeJob = manager.print(name, webView.createPrintDocumentAdapter(name), attributes.build());
                        call.resolve(new JSObject().put("ok", true));
                    } catch (RuntimeException error) {
                        clearView();
                        call.reject("GLASS_PRINT_FAILED");
                    }
                }
            });
            view.postDelayed(() -> {
                if (activeView == view && activeJob == null) {
                    clearView();
                    call.reject("GLASS_PRINT_LOAD_TIMEOUT");
                }
            }, 12000);
            view.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
        });
    }

    private void clearView() {
        if (activeView != null) activeView.destroy();
        activeView = null;
        activeJob = null;
    }

    @Override protected void handleOnDestroy() { clearView(); }
}
