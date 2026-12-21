import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// FCM needs google-services.json from the owner's Firebase project.
// Apply the plugin only when the file is present, so the agent still
// builds (polling-only) before Firebase is set up instead of failing
// the whole build on a missing optional file.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

android {
    namespace = "com.controlme.agent"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.controlme.agent"
        minSdk = 26
        targetSdk = 34
        versionCode = 25
        versionName = "2.2.0"

        // Supabase config comes from local.properties — never hardcoded.
        // local.properties keys: supabase.url, supabase.anon.key
        val localProps = Properties().apply {
            val f = rootProject.file("local.properties")
            if (f.exists()) f.inputStream().use { load(it) }
        }
        val supabaseUrl = localProps.getProperty("supabase.url", "")
        val supabaseAnonKey = localProps.getProperty("supabase.anon.key", "")
        buildConfigField("String", "SUPABASE_URL", "\"$supabaseUrl\"")
        buildConfigField("String", "SUPABASE_ANON_KEY", "\"$supabaseAnonKey\"")
    }

    // Release signing: the keystore lives only in GitHub Secrets
    // (KEYSTORE_BASE64 decoded to a temp file by CI, passwords via env).
    // Never commit a keystore or password to this repo.
    signingConfigs {
        create("release") {
            val ksPath = System.getenv("KEYSTORE_PATH")
            if (!ksPath.isNullOrBlank()) {
                storeFile = file(ksPath)
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            if (!System.getenv("KEYSTORE_PATH").isNullOrBlank()) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    composeOptions { kotlinCompilerExtensionVersion = "1.5.14" }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.04.01")
    implementation(composeBom)
    androidTestImplementation(composeBom)

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-compose:1.9.0")
    // ActivityResult APIs in the setup wizard need Fragment >= 1.3.0;
    // without this the release lint gate fails (InvalidFragmentVersionForActivityResult).
    implementation("androidx.fragment:fragment-ktx:1.6.2")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.7.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.7.0")
    implementation("androidx.work:work-runtime-ktx:2.9.0")

    // Networking: OkHttp + kotlinx.serialization (Supabase REST)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // 1.6.3, not 1.7.1: serialization 1.7.x requires Kotlin 2.0+ and
    // this project builds with Kotlin 1.9.23 (root build.gradle.kts);
    // 1.7.1 fails compilation with "requires at least Kotlin
    // 2.0.0-RC1". Upgrade both together when Kotlin moves to 2.x.
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.6.3")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.0")
    // QR rendering for the pairing code (pure Java, tiny)
    implementation("com.google.zxing:core:3.5.3")

    // Firebase Cloud Messaging — requires google-services.json (see README)
    implementation(platform("com.google.firebase:firebase-bom:33.1.2"))
    implementation("com.google.firebase:firebase-messaging-ktx")

    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
