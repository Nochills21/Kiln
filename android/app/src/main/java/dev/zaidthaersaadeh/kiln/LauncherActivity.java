package dev.zaidthaersaadeh.kiln;

/**
 * The whole app: Android Browser Helper opens @string/launch_url in a Trusted
 * Web Activity, which is the real browser running the deployed Kiln. Sessions,
 * the service worker and Google sign-in behave exactly as they do on the web.
 */
public class LauncherActivity extends com.google.androidbrowserhelper.trusted.LauncherActivity {
}
