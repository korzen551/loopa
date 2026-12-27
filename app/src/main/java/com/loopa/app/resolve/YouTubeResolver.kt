package com.loopa.app.resolve

import org.schabi.newpipe.extractor.MediaFormat
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.stream.AudioStream
import org.schabi.newpipe.extractor.stream.AudioTrackType
import org.schabi.newpipe.extractor.stream.DeliveryMethod
import org.schabi.newpipe.extractor.stream.Stream
import org.schabi.newpipe.extractor.stream.StreamExtractor
import org.schabi.newpipe.extractor.stream.VideoStream

/**
 * Wyciaga adres strumienia przez NewPipeExtractor.
 *
 * YouTube prawie nigdy nie daje juz jednego pliku z obrazem i dzwiekiem, wiec
 * bierzemy je osobno, a odtwarzacz gra oba naraz (LoopaMediaSourceFactory).
 * Adresy dalej domykaja sie leniwie, przy otwarciu strumienia, i same sie
 * odswiezaja, gdy wygasna.
 */
class YouTubeResolver : StreamResolver {

    override fun metadata(link: ParsedLink): TrackMetadata {
        val extractor = fetch(link)
        return TrackMetadata(
            title = extractor.name.orEmpty().ifBlank { link.fallbackTitle },
            author = extractor.uploaderName,
            thumbnailUrl = bestThumbnail(extractor),
            durationMs = extractor.length.coerceAtLeast(0) * 1000L,
        )
    }

    override fun stream(link: ParsedLink): ResolvedStream {
        val extractor = fetch(link)
        val picture = bestPicture(extractor.videoOnlyStreams.filterNotNull().filter(::isDirect))
        val sound = originalSound(extractor.audioStreams.filterNotNull().filter(::isDirect))
        val muxed = extractor.videoStreams.filterNotNull().filter(::isDirect).maxByOrNull { shortSide(it) }

        val (url, audioUrl) = when {
            picture != null && sound != null -> picture.content to sound.content
            muxed != null -> muxed.content to null
            // Film bez dzwieku tez sie zdarza; sam dzwiek - gdy obrazu naprawde nie ma.
            picture != null -> picture.content to null
            sound != null -> sound.content to null
            else -> throw ResolveException("YouTube nie zwrocil zadnego strumienia dla ${link.sourceId}")
        }

        return ResolvedStream(
            url = url,
            audioUrl = audioUrl,
            headers = mapOf("User-Agent" to Net.DESKTOP_UA),
            durationMs = extractor.length.coerceAtLeast(0) * 1000L,
            // Adresy googlevideo maja zwykle ~6h zycia; tniemy z zapasem.
            expiresAt = System.currentTimeMillis() + 3 * 60 * 60 * 1000L,
        )
    }

    private fun fetch(link: ParsedLink): StreamExtractor = try {
        ServiceList.YouTube.getStreamExtractor(LinkParser.youtubeUrl(link.sourceId)).apply { fetchPage() }
    } catch (e: Exception) {
        throw ResolveException("Nie udalo sie odczytac filmu z YouTube (${e.message})", e)
    }

    private fun isDirect(stream: Stream): Boolean =
        stream.deliveryMethod == DeliveryMethod.PROGRESSIVE_HTTP && !stream.content.isNullOrBlank()

    /**
     * Do 720p: na ekranie telefonu wystarcza, a film rusza szybko i nie zjada
     * pakietu danych. H.264 przed innymi formatami, bo kazdy telefon odtwarza go
     * sprzetowo.
     */
    private fun bestPicture(streams: List<VideoStream>): VideoStream? {
        val fitting = streams.filter { shortSide(it) in 1..MAX_SIDE }.ifEmpty { streams }
        val h264 = fitting.filter { it.codec.orEmpty().startsWith("avc") }
        return h264.maxByOrNull { shortSide(it) } ?: fitting.maxByOrNull { shortSide(it) }
    }

    /**
     * Glos autora, a nie dubbing. YouTube dorabia do filmow automatyczne
     * tlumaczenia na kilkanascie jezykow i podaje je razem z oryginalem, w tej
     * samej jakosci - wybor po samej jakosci trafial na przypadkowy jezyk.
     *
     * AAC przed Opusem: przy powtorce petli odtwarzacz nie umie w Opusie pominac
     * tego, co jest przed punktem petli - obraz stal, a dzwiek gral od zera.
     */
    private fun originalSound(streams: List<AudioStream>): AudioStream? {
        val original = streams.filter { it.audioTrackType == AudioTrackType.ORIGINAL }
            .ifEmpty { streams.filter { it.audioTrackType == null } }
            .ifEmpty { streams.filter { it.audioTrackType == AudioTrackType.SECONDARY } }
            .ifEmpty { streams }
        return original.filter { it.format == MediaFormat.M4A }.ifEmpty { original }
            .maxByOrNull { it.averageBitrate }
    }

    /** Krotszy bok obrazu: "720p" znaczy to samo dla filmu poziomego i pionowego. */
    private fun shortSide(stream: VideoStream): Int =
        if (stream.width > 0 && stream.height > 0) {
            minOf(stream.width, stream.height)
        } else {
            stream.resolution?.substringBefore('p')?.filter { it.isDigit() }?.toIntOrNull() ?: 0
        }

    private fun bestThumbnail(extractor: StreamExtractor): String? = runCatching {
        extractor.thumbnails.maxByOrNull { it.height }?.url
    }.getOrNull() ?: "https://i.ytimg.com/vi/${extractor.id}/hqdefault.jpg"

    private companion object {
        const val MAX_SIDE = 720
    }
}
