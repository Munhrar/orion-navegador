plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}
android {
    namespace = "com.orion.navegador"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.orion.navegador"
        minSdk = 21
        targetSdk = 35
        versionCode = 15
        versionName = "0.3.15"
    }
    // Assinatura ESTÁVEL (correção 0.3.13): APK debug do GitHub Actions usa
    // chave debug efêmera do runner — muda a cada build e o Android recusa
    // atualizar por cima (INSTALL_FAILED_UPDATE_INCOMPATIBLE). Com os secrets
    // ANDROID_KEYSTORE_* presentes, release E debug saem com a mesma chave
    // própria do Daniel; sem secrets, cai no debug efêmero (só para teste,
    // NÃO distribuir). A keystore nunca entra no repositório.
    val ksPath = System.getenv("ANDROID_KEYSTORE_PATH")
    val ksPass = System.getenv("ANDROID_KEYSTORE_PASSWORD")
    val keyAliasEnv = System.getenv("ANDROID_KEY_ALIAS")
    val keyPass = System.getenv("ANDROID_KEY_PASSWORD")
    val hasStableKey = !ksPath.isNullOrBlank() && !ksPass.isNullOrBlank() &&
        !keyAliasEnv.isNullOrBlank() && !keyPass.isNullOrBlank() &&
        file(ksPath).exists()
    signingConfigs {
        if (hasStableKey) create("orion") {
            storeFile = file(ksPath!!); storePassword = ksPass
            keyAlias = keyAliasEnv; keyPassword = keyPass
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            if (hasStableKey) signingConfig = signingConfigs.getByName("orion")
        }
        debug {
            if (hasStableKey) signingConfig = signingConfigs.getByName("orion")
        }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.core:core:1.13.1") // FileProvider (foto da câmera no seletor de arquivos)
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303") // org.json real nos testes locais (o stub do Android não executa)
}
