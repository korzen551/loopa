package com.loopa.app.media

import android.content.Context
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.drm.DrmSessionManagerProvider
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.MergingMediaSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import com.loopa.app.resolve.Net
import com.loopa.app.resolve.ResolveException
import com.loopa.app.resolve.ResolverRegistry
import com.loopa.app.resolve.StreamUnavailableException

/**
 * Zamienia adresy `loopa://play?...` na prawdziwe adresy strumieni i owija kazde
 * zrodlo w [LoopSegmentMediaSource], ktory robi z punktow petli czesc osi czasu.
 *
 * Rozwiazywanie dzieje sie leniwie, przy KAZDYM otwarciu zrodla (takze po
 * przewinieciu i po wznowieniu), wiec gdy podpisany adres wygasnie w trakcie
 * grania, ExoPlayer po prostu dostaje swiezy przy ponownym otwarciu.
 *
 * Pod spodem siedzi cache na dysku: kazde powtorzenie filmu to nowe otwarcie
 * zrodla, a bez cache oznaczaloby to sciaganie tego samego klipu z serwerow
 * TikToka czy YouTube'a przy kazdym obrocie petli.
 */
@UnstableApi
class LoopaMediaSourceFactory(
    context: Context,
    resolvers: ResolverRegistry,
    cache: Cache,
    private val onFullDuration: (trackId: String, durationMs: Long) -> Unit,
) : MediaSource.Factory {

    private val httpFactory = ChunkedDataSource.Factory(
        OkHttpDataSource.Factory(Net.client).setUserAgent(Net.DESKTOP_UA)
    )

    private val cachedHttpFactory = CacheDataSource.Factory()
        .setCache(cache)
        .setUpstreamDataSourceFactory(httpFactory)
        .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

    private val resolvingFactory = ResolvingDataSource.Factory(cachedHttpFactory, LoopaResolver(resolvers))

    /**
     * Owiniecie w DefaultDataSource jest tu konieczne, odkad filmy moga byc
     * pobrane do galerii: sam OkHttp nie otworzy adresu `content://`. Schematy
     * lokalne obsluguje DefaultDataSource (bez cache - plik juz jest na dysku),
     * a wszystko sieciowe (w tym nasze `loopa://`) leci przez warstwe
     * rozwiazujaca adresy i cache.
     */
    private val dataSourceFactory = DefaultDataSource.Factory(context, resolvingFactory)

    private val delegate = DefaultMediaSourceFactory(dataSourceFactory)
        .setLoadErrorHandlingPolicy(FreshAddressPolicy(resolvers))

    override fun setDrmSessionManagerProvider(provider: DrmSessionManagerProvider): MediaSource.Factory =
        apply { delegate.setDrmSessionManagerProvider(provider) }

    override fun setLoadErrorHandlingPolicy(policy: LoadErrorHandlingPolicy): MediaSource.Factory =
        apply { delegate.setLoadErrorHandlingPolicy(policy) }

    override fun getSupportedTypes(): IntArray = delegate.supportedTypes

    override fun createMediaSource(mediaItem: MediaItem): MediaSource =
        LoopSegmentMediaSource.wrap(withSound(mediaItem), mediaItem) { durationMs ->
            onFullDuration(mediaItem.mediaId, durationMs)
        }

    /** Obraz z osobnym dzwiekiem (YouTube) sklada sie w jeden film; reszta zostaje, jak jest. */
    private fun withSound(mediaItem: MediaItem): MediaSource {
        val picture = delegate.createMediaSource(mediaItem)
        val soundUri = mediaItem.localConfiguration?.uri?.let(PlayUri::audioPart) ?: return picture
        return MergingMediaSource(
            /* adjustPeriodTimeOffsets = */ true,
            // Dzwiek bywa o ulamek sekundy dluzszy od obrazu - bez wyrownania petla
            // konczylaby sie zamrozona klatka.
            /* clipDurations = */ true,
            picture,
            delegate.createMediaSource(mediaItem.buildUpon().setUri(soundUri).build()),
        )
    }

    /**
     * Serwer odrzucil adres (wygasl albo od razu byl nietrafiony) - pytamy zrodlo
     * o nowy i probujemy jeszcze raz, zamiast pokazywac blad az do wygasniecia
     * zapamietanego adresu.
     */
    private class FreshAddressPolicy(private val resolvers: ResolverRegistry) : DefaultLoadErrorHandlingPolicy() {

        override fun getRetryDelayMsFor(loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
            val status = generateSequence<Throwable>(loadErrorInfo.exception) { it.cause }
                .filterIsInstance<HttpDataSource.InvalidResponseCodeException>()
                .firstOrNull()?.responseCode
            if (status !in REJECTED || loadErrorInfo.errorCount > MAX_FRESH_ADDRESSES) {
                return super.getRetryDelayMsFor(loadErrorInfo)
            }
            PlayUri.trackId(loadErrorInfo.loadEventInfo.dataSpec.uri)?.let(resolvers::invalidate)
            return RETRY_DELAY_MS * loadErrorInfo.errorCount
        }

        private companion object {
            val REJECTED = setOf(403, 404, 410)
            const val MAX_FRESH_ADDRESSES = 2
            const val RETRY_DELAY_MS = 600L
        }
    }

    private class LoopaResolver(
        private val resolvers: ResolverRegistry,
    ) : ResolvingDataSource.Resolver {

        override fun resolveDataSpec(dataSpec: DataSpec): DataSpec {
            val link = PlayUri.toLink(dataSpec.uri) ?: return dataSpec
            val stream = try {
                // Wolane na watku ladowania ExoPlayera - blokowanie jest tu poprawne.
                resolvers.streamBlocking(link)
            } catch (e: ResolveException) {
                throw StreamUnavailableException(e.message ?: "Nie udało się otworzyć tego filmu.")
            }
            // Gdy film przyszedl jednak w jednym pliku, obie czesci graja z niego.
            val audioUrl = stream.audioUrl.takeIf { PlayUri.isAudioPart(dataSpec.uri) }
            return dataSpec.buildUpon()
                .setUri(android.net.Uri.parse(audioUrl ?: stream.url))
                .setHttpRequestHeaders(stream.headers)
                // Klucz cache zyje tyle, co jeden rozwiazany adres. Ten sam film po
                // ponownym rozwiazaniu moze przyjsc w innym wariancie (inna
                // rozdzielczosc, inny plik na serwerze) - sklejenie bajtow z dwoch
                // roznych plikow daloby zepsute wideo.
                .setKey("${link.trackId}@${stream.expiresAt}" + if (audioUrl != null) "#audio" else "")
                .build()
        }
    }
}
