package com.loopa.app.media

import android.net.Uri
import android.os.Bundle
import androidx.core.net.toUri
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import com.loopa.app.data.LoopSettings
import com.loopa.app.data.PlaylistEntry
import com.loopa.app.data.RepeatMode
import com.loopa.app.data.Source
import com.loopa.app.data.Track
import com.loopa.app.resolve.ParsedLink

/** Film + petla, ktora ma go dotyczyc w tym konkretnym kontekscie odtwarzania. */
data class PlayableItem(
    val track: Track,
    val loop: LoopSettings,
    /** Id wpisu playlisty, gdy gramy z playlisty; null przy pojedynczym filmie. */
    val playlistItemId: Long? = null,
) {
    companion object {
        fun of(entry: PlaylistEntry) = PlayableItem(entry.track, entry.loop, entry.item.id)
        fun of(track: Track) = PlayableItem(track, track.loop, null)
    }
}

/**
 * Adres-zastepnik. Prawdziwy link do strumienia powstaje dopiero przy otwarciu
 * zrodla przez ExoPlayera, w [LoopaMediaSourceFactory] - dzieki temu nic, co
 * wygasa, nie musi byc znane z gory ani zapisywane.
 */
object PlayUri {
    private const val SCHEME = "loopa"

    /**
     * Kopia z dysku zastepuje strumien tylko wtedy, gdy obejmuje CALY film.
     *
     * Fragment wyciety do galerii (np. minuta z trzygodzinnego nagrania) zostaje
     * fragmentem w galerii - w apce ten film nadal ma lecec w calosci, tak jak
     * u zrodla.
     */
    fun forTrack(track: Track): Uri =
        track.localUri?.takeIf { track.hasFullLocalCopy }?.let(Uri::parse)
            ?: Uri.Builder()
                .scheme(SCHEME)
                .authority("play")
                .appendQueryParameter("id", track.id)
                .appendQueryParameter("src", track.source.name)
                .appendQueryParameter("sid", track.sourceId)
                .appendQueryParameter("u", track.url)
                .build()

    fun isPlayUri(uri: Uri): Boolean = uri.scheme == SCHEME

    /** Odtwarza [ParsedLink] z adresu-zastepnika, bez dotykania bazy. */
    fun toLink(uri: Uri): ParsedLink? {
        if (!isPlayUri(uri)) return null
        val source = runCatching { Source.valueOf(uri.getQueryParameter("src").orEmpty()) }.getOrNull() ?: return null
        val sourceId = uri.getQueryParameter("sid") ?: return null
        val url = uri.getQueryParameter("u") ?: return null
        return ParsedLink(source = source, sourceId = sourceId, canonicalUrl = url)
    }

    fun trackId(uri: Uri): String? = uri.getQueryParameter("id")

    /**
     * YouTube daje obraz i dzwiek osobno, wiec dostaje dwa zrodla: zwykly adres
     * to obraz, a ten - dzwiek tego samego filmu. Null, gdy film jest w jednym pliku.
     */
    fun audioPart(uri: Uri): Uri? {
        if (!isPlayUri(uri) || uri.getQueryParameter("src") != Source.YOUTUBE.name) return null
        return uri.buildUpon().appendQueryParameter(PART, AUDIO).build()
    }

    fun isAudioPart(uri: Uri): Boolean = isPlayUri(uri) && uri.getQueryParameter(PART) == AUDIO

    private const val PART = "part"
    private const val AUDIO = "audio"
}

object LoopKeys {
    const val START = "loopa.start"
    const val LOOP_START = "loopa.loopStart"
    const val END = "loopa.end"
    const val MODE = "loopa.mode"
    const val COUNT = "loopa.count"
    const val SPEED = "loopa.speed"
    const val ITEM_ID = "loopa.itemId"
    const val SOURCE = "loopa.source"
    const val FULL_DURATION = "loopa.fullDuration"
}

fun PlayableItem.loopBundle(): Bundle = Bundle().apply {
    putLong(LoopKeys.START, loop.startMs)
    putLong(LoopKeys.LOOP_START, loop.loopStartMs)
    putLong(LoopKeys.END, loop.endMs)
    putString(LoopKeys.MODE, loop.repeatMode.name)
    putInt(LoopKeys.COUNT, loop.repeatCount)
    putFloat(LoopKeys.SPEED, loop.speed)
    putLong(LoopKeys.ITEM_ID, playlistItemId ?: -1L)
    putString(LoopKeys.SOURCE, track.source.name)
    // Z wlasnym koncem segmentu odtwarzacz zna juz tylko dlugosc do tego konca,
    // a paski i edytor dalej potrzebuja calego filmu.
    putLong(LoopKeys.FULL_DURATION, track.durationMs)
}

fun MediaItem?.loopSettings(): LoopSettings {
    val extras = this?.mediaMetadata?.extras ?: return LoopSettings.Default
    if (!extras.containsKey(LoopKeys.START)) return LoopSettings.Default
    return LoopSettings(
        startMs = extras.getLong(LoopKeys.START),
        loopStartMs = extras.getLong(LoopKeys.LOOP_START),
        endMs = extras.getLong(LoopKeys.END),
        repeatMode = runCatching { RepeatMode.valueOf(extras.getString(LoopKeys.MODE).orEmpty()) }
            .getOrDefault(RepeatMode.OFF),
        repeatCount = extras.getInt(LoopKeys.COUNT, 3),
        speed = extras.getFloat(LoopKeys.SPEED, 1f),
    )
}

fun MediaItem?.playlistItemId(): Long? =
    this?.mediaMetadata?.extras?.getLong(LoopKeys.ITEM_ID, -1L)?.takeIf { it >= 0L }

/** Dlugosc calego filmu z bazy; 0, gdy jeszcze nieznana. */
fun MediaItem?.fullDurationMs(): Long =
    this?.mediaMetadata?.extras?.getLong(LoopKeys.FULL_DURATION, 0L)?.coerceAtLeast(0L) ?: 0L

fun PlayableItem.toMediaItem(): MediaItem {
    val metadata = MediaMetadata.Builder()
        .setTitle(track.title)
        .setArtist(track.author ?: track.source.label)
        .setAlbumTitle(track.source.label)
        .setArtworkUri(track.thumbnailUrl?.toUri())
        .setIsBrowsable(false)
        .setIsPlayable(true)
        .setExtras(loopBundle())
        .build()

    return MediaItem.Builder()
        .setMediaId(track.id)
        .setMediaMetadata(metadata)
        // localConfiguration nie przezywa drogi kontroler -> sesja, wiec adres
        // jedzie w requestMetadata i jest odtwarzany po stronie serwisu.
        .setRequestMetadata(
            MediaItem.RequestMetadata.Builder()
                .setMediaUri(PlayUri.forTrack(track))
                .build()
        )
        .build()
}

val Source.label: String
    get() = when (this) {
        Source.YOUTUBE -> "YouTube"
        Source.TIKTOK -> "TikTok"
    }
