package com.loopa.app.media

import android.net.Uri
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.TransferListener

/**
 * Pobiera pliki YouTube'a kawalkami, tak jak robi to jego wlasny odtwarzacz.
 *
 * Poproszony o caly plik naraz, serwer YouTube'a wysyla go wolniej, niz film sie
 * gra (dzwiek potrafi isc po 30 kB/s) - film ruszal po kilkunastu sekundach,
 * a petla stawala na koncu. O kawalek podanej dlugosci - od razu z pelna
 * predkoscia. Inne serwery (TikTok) dostaja zwykle zapytanie.
 */
@UnstableApi
class ChunkedDataSource(private val upstream: HttpDataSource) : DataSource {

    private var spec: DataSpec? = null
    private var position = 0L
    private var end = C.LENGTH_UNSET.toLong()
    private var chunkEnd = 0L

    override fun addTransferListener(transferListener: TransferListener) =
        upstream.addTransferListener(transferListener)

    override fun open(dataSpec: DataSpec): Long {
        if (dataSpec.uri.host?.endsWith(YOUTUBE_FILES) != true) {
            spec = null
            return upstream.open(dataSpec)
        }
        spec = dataSpec
        position = dataSpec.position
        end = if (dataSpec.length == C.LENGTH_UNSET.toLong()) dataSpec.length else position + dataSpec.length
        openChunk()
        if (end == C.LENGTH_UNSET.toLong()) {
            // "bytes 0-4194303/82731204" - rozmiar calego pliku stoi po ukosniku.
            val total = upstream.responseHeaders.entries
                .firstOrNull { it.key.equals("Content-Range", ignoreCase = true) }
                ?.value?.firstOrNull()?.substringAfterLast('/')?.toLongOrNull()
                ?: return C.LENGTH_UNSET.toLong()
            end = total
        }
        return end - position
    }

    private fun openChunk() {
        val whole = checkNotNull(spec)
        val left = if (end == C.LENGTH_UNSET.toLong()) CHUNK_BYTES else end - position
        val length = minOf(CHUNK_BYTES, left)
        upstream.open(whole.subrange(position - whole.position, length))
        chunkEnd = position + length
    }

    override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        if (spec == null) return upstream.read(buffer, offset, length)
        if (length == 0) return 0
        if (end != C.LENGTH_UNSET.toLong() && position >= end) return C.RESULT_END_OF_INPUT
        if (position >= chunkEnd) {
            upstream.close()
            openChunk()
        }
        val read = upstream.read(buffer, offset, length)
        if (read == C.RESULT_END_OF_INPUT) return read
        position += read
        return read
    }

    override fun getUri(): Uri? = upstream.uri

    override fun getResponseHeaders(): Map<String, List<String>> = upstream.responseHeaders

    override fun close() {
        spec = null
        upstream.close()
    }

    class Factory(private val upstream: HttpDataSource.Factory) : DataSource.Factory {
        override fun createDataSource(): DataSource = ChunkedDataSource(upstream.createDataSource())
    }

    private companion object {
        const val YOUTUBE_FILES = ".googlevideo.com"
        const val CHUNK_BYTES = 4L * 1024 * 1024
    }
}
