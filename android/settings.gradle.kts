// ControlMe — Android Agent (Managed Device)
// Kotlin + Jetpack Compose, minSdk 26, targetSdk 34.
// Device Owner is OPTIONAL: without official provisioning the agent runs in
// best-effort mode (UsageStats + Accessibility overlay). See README.md.
pluginManagement {
    repositories {
        google()
        // Google's Maven Central mirror first: repo.maven.apache.org
        // rate-limits CI runners (HTTP 429) and broke release builds.
        maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2") }
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2") }
        mavenCentral()
    }
}
rootProject.name = "ControlMe"
include(":app")
