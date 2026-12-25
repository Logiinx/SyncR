package com.logiinx.syncr.purifier;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Toast;

// Opens SyncR's mini remote (PurifierEntry.kt there) and closes. Java, not Kotlin: a few KB.
public class OpenRemote extends Activity {
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    try {
      startActivity(
        new Intent(Intent.ACTION_MAIN)
          .setClassName(BuildConfig.SYNCR, "com.logiinx.syncr.PurifierEntry")
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
    } catch (ActivityNotFoundException | SecurityException error) {
      Toast.makeText(this, R.string.no_syncr, Toast.LENGTH_LONG).show(); // SyncR removed, or too old
    }
    finish();
  }
}
