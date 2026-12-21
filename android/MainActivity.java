package space.plainlist.flow;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.*;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

public final class MainActivity extends Activity {
    private static final String HOST = "flow.plainlist.space";
    private WebView view;
    private PermissionRequest mic;
    private byte[] export;
    private ValueCallback<Uri[]> importFile;

    private static boolean flow(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getEncodedAuthority());
    }

    private WebResourceResponse resource(WebResourceRequest request) {
        Uri url = request.getUrl();
        if (!flow(url)) return null;
        String path = url.getEncodedPath();
        if (path.startsWith("/api/") || path.startsWith("/sfu/") || path.startsWith("/ws/")) return null;
        // No network fallback for a missing local asset, including Worker loads.
        String file = path.matches("/(login|history|admin|friends|meeting/(?:[0-9]+|guest|companion)|invite/[0-9]+)?")
            ? "index.html" : path.substring(1);
        try {
            if (!file.matches("[a-zA-Z0-9_./-]+") || file.contains("..")) throw new IOException();
            String type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" :
                file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".json") ? "application/json" :
                file.endsWith(".html") ? "text/html" : file.endsWith(".png") ? "image/png" :
                file.endsWith(".svg") ? "image/svg+xml" : file.endsWith(".txt") ? "text/plain" :
                file.endsWith(".webmanifest") ? "application/manifest+json" : "application/octet-stream";
            return new WebResourceResponse(type, type.startsWith("text/") ? "utf-8" : null, 200, "OK",
                Collections.singletonMap("Cache-Control","no-store"), getAssets().open(file));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain","utf-8",404,"Not Found",Collections.emptyMap(),
                new ByteArrayInputStream(new byte[0]));
        }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        view = new WebView(this);
        // A WebView draws its own viewport and ignores View padding.
        // Apply the system bar and keyboard insets to its container.
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(0xfff4f6fa);
        frame.addView(view);
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        frame.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        setContentView(frame);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        WebSettings settings = view.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString()+" FlowPack/1");
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                return !flow(r.getUrl()) || r.getUrl().getPath().startsWith("/api/");
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r) {
                return resource(r);
            }
        });
        view.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest r) {
                String[] resources = r.getResources();
                if (!flow(r.getOrigin()) || mic!=null || resources.length!=1 ||
                    !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0])) { r.deny(); return; }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)
                    r.grant(resources);
                else {
                    mic=r;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},1);
                }
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (mic==r) mic=null; }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback, FileChooserParams options) {
                if (v.getUrl()==null || !flow(Uri.parse(v.getUrl())) || importFile!=null ||
                    options.getMode()!=FileChooserParams.MODE_OPEN) return false;
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"text/markdown","text/plain","text/x-markdown","application/octet-stream"});
                try { importFile=callback; startActivityForResult(pick,3); return true; }
                catch (android.content.ActivityNotFoundException e) { importFile=null; return false; }
            }
            @Override public boolean onJsPrompt(WebView v,String url,String message,String text,JsPromptResult result) {
                if (!flow(Uri.parse(url)) || !message.startsWith("FlowExport/")) return false;
                String name=message.substring("FlowExport/".length());
                if (export!=null || text==null || !name.matches("Flow-[0-9]{9}-[a-zA-Z一-龥]+[.](txt|json|md|doc|pdf)")) {
                    result.cancel(); return true;
                }
                String type=name.endsWith(".doc") ? "application/msword" : name.endsWith(".pdf") ? "application/pdf" :
                    name.endsWith(".md") ? "text/markdown" : name.endsWith(".txt") ? "text/plain" : "application/json";
                try {
                    export=(name.endsWith(".pdf") || name.endsWith(".doc")) ? android.util.Base64.decode(text,android.util.Base64.DEFAULT) : text.getBytes(StandardCharsets.UTF_8);
                } catch (IllegalArgumentException e) { result.cancel(); return true; }
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(type).putExtra(Intent.EXTRA_TITLE,name);
                try { startActivityForResult(intent,2); result.confirm(""); }
                catch (android.content.ActivityNotFoundException e) { export=null; result.cancel(); notice("无法打开文件选择器"); }
                return true;
            }
        });
        view.loadUrl("https://"+HOST+"/");
    }

    private void notice(String text) { Toast.makeText(this, text, Toast.LENGTH_SHORT).show(); }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] grants) {
        super.onRequestPermissionsResult(code,permissions,grants);
        if (code!=1 || mic==null) return;
        if (grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED) mic.grant(mic.getResources());
        else mic.deny();
        mic=null;
    }
    @Override protected void onActivityResult(int code,int result,Intent data) {
        super.onActivityResult(code,result,data);
        if (code==3 && importFile!=null) {
            Uri uri=result==RESULT_OK && data!=null ? data.getData() : null;
            ValueCallback<Uri[]> callback=importFile;
            importFile=null;
            callback.onReceiveValue(uri!=null && "content".equals(uri.getScheme()) ? new Uri[]{uri} : null);
            return;
        }
        if (code!=2) return;
        byte[] bytes=export;
        export=null;
        if (result!=RESULT_OK || data==null || data.getData()==null || bytes==null) return;
        try (OutputStream out=getContentResolver().openOutputStream(data.getData())) {
            if (out==null) throw new IOException();
            out.write(bytes);
            notice("文件已导出");
        } catch (IOException | SecurityException e) { notice("导出失败，请重试"); }
    }
    @Override public void onBackPressed() {
        if (view.canGoBack()) view.goBack(); else moveTaskToBack(true);
    }
    @Override public void onDestroy() {
        view.destroy();
        super.onDestroy();
    }
}
