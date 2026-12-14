// Top-level build file — ControlMe Android Agent
plugins {
    id("com.android.application") version "8.3.2" apply false
    id("org.jetbrains.kotlin.android") version "1.9.24" apply false
    // Required for @Serializable: without the compiler plugin no
    // serializers are generated and the data layer does not compile.
    id("org.jetbrains.kotlin.plugin.serialization") version "1.9.24" apply false
    id("com.google.gms.google-services") version "4.4.2" apply false
}
