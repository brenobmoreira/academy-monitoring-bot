import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val shapeOrigin = providers.gradleProperty("shapeOrigin")
    .orElse("https://vps-be20beb4.vps.ovh.net").get()
val endpoint = URI(shapeOrigin)
require(endpoint.scheme == "https" && endpoint.host != null &&
    endpoint.port in listOf(-1, 443) && shapeOrigin == "https://${endpoint.host}" +
        (if (endpoint.port == 443) ":443" else "")) {
    "Use -PshapeOrigin=https://host sem credenciais, caminho ou parâmetros."
}

android {
    namespace = "br.app.shape"
    compileSdk = 36
    defaultConfig {
        applicationId = "br.app.shape"
        minSdk = 28
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "SHAPE_ORIGIN", "\"https://${endpoint.host.lowercase()}\"")
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) }
}

dependencies {
    implementation("androidx.activity:activity:1.11.0")
    implementation("androidx.core:core:1.17.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("androidx.health.connect:connect-client:1.1.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    testImplementation("junit:junit:4.13.2")
}
