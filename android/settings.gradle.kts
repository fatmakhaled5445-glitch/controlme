// ControlMe — Android Agent (Managed Device)
// Kotlin + Jetpack Compose, minSdk 26, targetSdk 34.
// Device Owner is OPTIONAL: without official provisioning the agent runs in
// best-effort mode (UsageStats + Accessibility overlay). See README.md.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "ControlMe"
include(":app")
