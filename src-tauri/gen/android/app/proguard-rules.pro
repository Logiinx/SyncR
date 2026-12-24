# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# Called by name from SyncR's Rust part (link_android.rs): the release build's shrinking must
# keep these names, or the link with the PC breaks only in the release app (tests/androidKeep.test.ts
# checks that none is missing)
-keep class com.logiinx.syncr.PhoneLink { native <methods>; }
-keep class com.logiinx.syncr.PairingStore { public static *; }
-keep class com.logiinx.syncr.LinkReader { public static *; }
-keep class com.logiinx.syncr.PhoneClipboard { public static *; }
-keep class com.logiinx.syncr.FileTransfers { public static *; }
