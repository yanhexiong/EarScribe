package com.yhx.listening;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.URI;

@CapacitorPlugin(name = "ListeningPlatform")
public class ListeningPlatformPlugin extends Plugin {
    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("需要有效的网址");
            return;
        }

        final URI parsed;
        try {
            parsed = new URI(rawUrl);
        } catch (Exception error) {
            call.reject("需要有效的网址");
            return;
        }

        String scheme = parsed.getScheme();
        if (parsed.getHost() == null
            || parsed.getUserInfo() != null
            || !("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))) {
            call.reject("只允许打开 HTTP 或 HTTPS 网页");
            return;
        }

        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(parsed.toASCIIString()));
        try {
            getActivity().startActivity(intent);
            call.resolve();
        } catch (ActivityNotFoundException error) {
            call.reject("设备上没有可打开此网页的应用");
        } catch (Exception error) {
            call.reject("无法打开外部网页");
        }
    }
}
