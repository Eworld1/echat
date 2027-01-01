package com.echat.app.capacitor;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import android.util.Base64;

/**
 * Echat files on the phone:
 * - saveToGallery: a photo / video someone sent me, into the Gallery (Pictures/Echat or Movies/Echat).
 *   Only https links; at most 100 MB. Used by Settings > Chats > Save to Photos.
 * - saveText: an exported chat as a .txt file in Downloads/Echat.
 * - shareText: the same file through Android's share sheet (WhatsApp, email, Drive…).
 * Android 10 and newer (no storage permission needed there); older phones are told it's not available.
 */
@CapacitorPlugin(name = "EchatFiles")
public class EchatFilesPlugin extends Plugin {
    private static final long MAX_BYTES = 100L * 1024 * 1024;

    private static String safeName(String name, String fallback) {
        String clean = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\n\\r]", "_").trim();
        if (clean.isEmpty()) clean = fallback;
        return clean.length() > 80 ? clean.substring(0, 80) : clean;
    }

    @PluginMethod
    public void saveToGallery(PluginCall call) {
        String url = call.getString("url", "");
        String mime = call.getString("mimeType", "image/jpeg");
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("Saving to the Gallery needs Android 10 or newer.", "old_android"); return; }
        if (url == null || !url.startsWith("https://")) { call.reject("Only https links can be saved.", "bad_url"); return; }
        boolean video = mime != null && mime.startsWith("video/");
        if (mime == null || !(mime.startsWith("image/") || video)) { call.reject("Only photos and videos.", "bad_type"); return; }
        String name = safeName(call.getString("name", ""), "Echat " + System.currentTimeMillis());
        new Thread(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            Uri collection = video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, (video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/Echat");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            values.put(MediaStore.MediaColumns.DATE_TAKEN, System.currentTimeMillis()); // shows at the top of Recent
            Uri item = null;
            HttpURLConnection connection = null;
            try {
                item = resolver.insert(collection, values);
                if (item == null) throw new Exception("The Gallery did not accept the file.");
                connection = (HttpURLConnection) new URL(url).openConnection();
                connection.setConnectTimeout(20000);
                connection.setReadTimeout(60000);
                connection.setInstanceFollowRedirects(true);
                if (connection.getResponseCode() != 200) throw new Exception("Download failed (" + connection.getResponseCode() + ").");
                long total = 0;
                try (InputStream in = connection.getInputStream(); OutputStream out = resolver.openOutputStream(item)) {
                    if (out == null) throw new Exception("Could not write the file.");
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        total += read;
                        if (total > MAX_BYTES) throw new Exception("The file is larger than 100 MB.");
                        out.write(buffer, 0, read);
                    }
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(item, done, null, null);
                JSObject result = new JSObject();
                result.put("saved", true);
                call.resolve(result);
            } catch (Exception error) {
                if (item != null) { try { resolver.delete(item, null, null); } catch (Exception ignored) { } }
                call.reject(error.getMessage() == null ? "Could not save." : error.getMessage(), "failed");
            } finally {
                if (connection != null) connection.disconnect();
            }
        }).start();
    }

    /**
     * A photo / video the website already has (inside a message, or downloaded through Echat's relay when this
     * network blocks the photo host): its bytes, saved into Pictures/Echat (Movies/Echat). At most 50 MB.
     */
    @PluginMethod
    public void saveImageData(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("Saving to the Gallery needs Android 10 or newer.", "old_android"); return; }
        String mime = call.getString("mimeType", "image/jpeg");
        boolean video = mime != null && mime.startsWith("video/");
        if (mime == null || !(mime.startsWith("image/") || video)) { call.reject("Only photos and videos can be saved to the Gallery.", "bad_type"); return; }
        String data = call.getString("base64", "");
        String name = safeName(call.getString("name", ""), "Echat " + System.currentTimeMillis());
        new Thread(() -> {
            ContentResolver resolver = getContext().getContentResolver();
            Uri item = null;
            try {
                byte[] bytes = Base64.decode(data == null ? "" : data, Base64.DEFAULT);
                if (bytes.length == 0) throw new Exception("The photo is empty.");
                if (bytes.length > 50L * 1024 * 1024) throw new Exception("The file is larger than 50 MB.");
                Uri collection = video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, (video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/Echat");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                values.put(MediaStore.MediaColumns.DATE_TAKEN, System.currentTimeMillis());
                item = resolver.insert(collection, values);
                if (item == null) throw new Exception("The Gallery did not accept the file.");
                try (OutputStream out = resolver.openOutputStream(item)) {
                    if (out == null) throw new Exception("Could not write the file.");
                    out.write(bytes);
                }
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(item, done, null, null);
                JSObject result = new JSObject();
                result.put("saved", true);
                call.resolve(result);
            } catch (Exception error) {
                if (item != null) { try { resolver.delete(item, null, null); } catch (Exception ignored) { } }
                call.reject(error.getMessage() == null ? "Could not save." : error.getMessage(), "failed");
            }
        }).start();
    }

    @PluginMethod
    public void saveText(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) { call.reject("Saving files needs Android 10 or newer. Use Share instead.", "old_android"); return; }
        String name = safeName(call.getString("name", ""), "Echat chat.txt");
        String text = call.getString("text", "");
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Echat");
        try {
            Uri item = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (item == null) throw new Exception("Could not save the file.");
            try (OutputStream out = resolver.openOutputStream(item)) {
                if (out == null) throw new Exception("Could not write the file.");
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            JSObject result = new JSObject();
            result.put("saved", true);
            result.put("folder", "Downloads/Echat");
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Could not save." : error.getMessage(), "failed");
        }
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        String name = safeName(call.getString("name", ""), "Echat chat.txt");
        String text = call.getString("text", "");
        String title = call.getString("title", "Share chat");
        try {
            File dir = new File(getContext().getCacheDir(), "exports");
            if (!dir.exists() && !dir.mkdirs()) throw new Exception("Could not prepare the file.");
            File file = new File(dir, name);
            try (FileOutputStream out = new FileOutputStream(file)) { out.write(text.getBytes(StandardCharsets.UTF_8)); }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, name);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, title);
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            JSObject result = new JSObject();
            result.put("shared", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Could not share." : error.getMessage(), "failed");
        }
    }
}
