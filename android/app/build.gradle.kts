plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val appVersionName = (project.findProperty("APP_VERSION_NAME") as String?) ?: "1.0.0"
val appVersionCode = ((project.findProperty("APP_VERSION_CODE") as String?)?.toIntOrNull()) ?: 10000
val nativeRevRaw = ((project.findProperty("NATIVE_REV") as String?) ?: "dev")
    .replace(Regex("[^a-fA-F0-9]"), "")
    .lowercase()
    .ifEmpty { "dev" }

android {
    namespace = "dev.paipureview.app"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.paipureview.app"
        minSdk = 26
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersionName
        buildConfigField("String", "NATIVE_REV", "\"$nativeRevRaw\"")

        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }

    flavorDimensions += "distribution"
    productFlavors {
        create("direct") {
            dimension = "distribution"
            buildConfigField("boolean", "ENABLE_SELF_UPDATE", "true")
        }
        create("play") {
            dimension = "distribution"
            buildConfigField("boolean", "ENABLE_SELF_UPDATE", "false")
        }
    }

    signingConfigs {
        val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
        val ksPass = System.getenv("ANDROID_KEYSTORE_PASSWORD")
        val keyAliasEnv = System.getenv("ANDROID_KEY_ALIAS")
        val keyPass = System.getenv("ANDROID_KEY_PASSWORD")
        if (!ksPath.isNullOrBlank() && !ksPass.isNullOrBlank() && !keyAliasEnv.isNullOrBlank() && !keyPass.isNullOrBlank()) {
            create("releaseCustom") {
                storeFile = file(ksPath)
                storePassword = ksPass
                keyAlias = keyAliasEnv
                keyPassword = keyPass
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isDebuggable = false
            // Use custom release keystore when provided; fall back to debug key only if no custom keystore env is set.
            signingConfig = signingConfigs.findByName("releaseCustom") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
}

val verifyReleaseSigning = tasks.register("verifyReleaseSigning") {
    val envPath = System.getenv("ANDROID_KEYSTORE_PATH")
    val signingFile = android.signingConfigs.findByName("releaseCustom")?.storeFile
    doLast {
        if (!envPath.isNullOrBlank()) {
            check(signingFile?.isFile == true) {
                "ANDROID_KEYSTORE_PATH is set but releaseCustom signing config is incomplete or file is missing."
            }
        }
    }
}

tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    dependsOn(verifyReleaseSigning)
}

dependencies {
    testImplementation("junit:junit:4.13.2")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
