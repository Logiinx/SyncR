import java.util.Properties

// The small "Purifier" app: only opens the purifier's mini remote in SyncR (PurifierEntry.kt), so
// app panels that take each app once (One Hand Operation) can hold both. Its APK travels inside
// SyncR's (app/build.gradle.kts), which installs it from Settings → Air purifier (PurifierApp.kt).
plugins {
    id("com.android.application")
}

// The same signing key as SyncR (see app/build.gradle.kts)
val keystorePropertiesFile = rootProject.file("keystore.properties")
val keystoreProperties = Properties().apply {
    if (keystorePropertiesFile.exists()) {
        keystorePropertiesFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "com.logiinx.syncr.purifier"
    if (keystorePropertiesFile.exists()) {
        signingConfigs {
            create("release") {
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("password")
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("password")
            }
        }
    }
    defaultConfig {
        applicationId = "com.logiinx.syncr.purifier"
        minSdk = 24
        targetSdk = 37
        // Raise both when this app changes (its own version, not SyncR's)
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "SYNCR", "\"com.logiinx.syncr\"")
    }
    buildTypes {
        // The test app's own one, beside the real one
        getByName("debug") {
            applicationIdSuffix = ".debug"
            buildConfigField("String", "SYNCR", "\"com.logiinx.syncr.debug\"")
        }
        getByName("release") {
            if (keystorePropertiesFile.exists()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}
