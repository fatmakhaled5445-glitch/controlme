package com.controlme.agent.ui

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import org.json.JSONObject

/** Speech to text with the phone's own recogniser (main thread only). */
class Dictation(private val activity: Activity, private val send: (JSONObject) -> Unit) : RecognitionListener {
    private var rec: SpeechRecognizer? = null
    private var last = ""

    fun available() = SpeechRecognizer.isRecognitionAvailable(activity)

    fun start() {
        cancel(); last = ""
        rec = SpeechRecognizer.createSpeechRecognizer(activity).also {
            it.setRecognitionListener(this)
            it.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ar-EG")
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 3500L)
                .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 3500L))
        }
    }
    fun stop() { rec?.stopListening() }
    fun cancel() { rec?.destroy(); rec = null }

    private fun text(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
    override fun onPartialResults(b: Bundle?) { val t = text(b); if (t.isNotBlank()) { last = t; send(JSONObject().put("text", t)) } }
    override fun onResults(b: Bundle?) { val t = text(b).ifBlank { last }; cancel(); send(JSONObject().put("text", t).put("final", true).put("end", true)) }
    override fun onError(code: Int) {
        cancel()
        // Words already heard are kept even when it ends with an error.
        if (last.isNotBlank()) { send(JSONObject().put("text", last).put("final", true).put("end", true)); return }
        send(JSONObject().put("error", when (code) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "ما سمعتش حاجة. دوس وجرّب تاني."
            SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> "محتاج نت عشان الكلام يتكتب."
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "اسمح بالمايك من إعدادات التطبيق."
            else -> "الكلام مش راضي يشتغل. اكتب بالكيبورد."
        }))
    }
    override fun onReadyForSpeech(p: Bundle?) = Unit
    override fun onBeginningOfSpeech() = Unit
    override fun onRmsChanged(v: Float) = Unit
    override fun onBufferReceived(b: ByteArray?) = Unit
    override fun onEndOfSpeech() = Unit
    override fun onEvent(t: Int, p: Bundle?) = Unit
}
