package com.loopa.app.ui.feed

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.DriveFileMove
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.OpenInNew
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import com.loopa.app.media.label
import com.loopa.app.ui.common.MoveToPlaylistDialog
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Repeat
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import com.loopa.app.data.PlaylistEntry
import com.loopa.app.data.effectivePlayCount
import com.loopa.app.media.PlayerConnection
import com.loopa.app.ui.appViewModel
import com.loopa.app.ui.common.EmptyState
import com.loopa.app.ui.common.PhotoCarousel
import androidx.compose.material3.OutlinedButton
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import com.loopa.app.download.DownloadState
import com.loopa.app.ui.common.formatTime
import com.loopa.app.ui.download.DownloadProgressBar
import com.loopa.app.ui.download.DownloadSheet
import com.loopa.app.ui.player.LoopEditorSheet
import com.loopa.app.ui.player.LoopScope
import com.loopa.app.ui.player.rememberPlayerState
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Playlista jak w TikToku: jeden film na ekran, przewijanie palcem w pionie,
 * biezacy klip leci w kolko. Automatyczne przewijanie i predkosc wlaczaja sie
 * osobno, w menu pod ikonami w gornym pasku.
 */
@UnstableApi
@Composable
fun FeedScreen(
    playlistId: Long,
    onBack: () -> Unit,
    startIndex: Int = 0,
) {
    val vm: FeedViewModel = appViewModel(key = "feed-$playlistId") { FeedViewModel(it, playlistId) }
    val state by vm.state.collectAsStateWithLifecycle()
    val photos by vm.photos.collectAsStateWithLifecycle()
    val player = rememberPlayerState()
    val scope = rememberCoroutineScope()

    var showLoopEditor by remember { mutableStateOf(false) }
    var showAutoAdvance by remember { mutableStateOf(false) }
    var showSpeed by remember { mutableStateOf(false) }
    var showDownload by remember { mutableStateOf(false) }
    var showMenu by remember { mutableStateOf(false) }
    var showMove by remember { mutableStateOf(false) }
    val otherPlaylists by vm.otherPlaylists.collectAsStateWithLifecycle()
    val uriHandler = LocalUriHandler.current
    val context = LocalContext.current

    val pagerState = rememberPagerState(
        initialPage = startIndex,
        pageCount = { state.entries.size },
    )

    LaunchedEffect(state.entries.size) {
        if (state.entries.isNotEmpty()) vm.ensureQueue(pagerState.currentPage)
    }

    // Palec prowadzi odtwarzacz.
    LaunchedEffect(pagerState) {
        snapshotFlow { pagerState.settledPage }.collect { page ->
            if (state.entries.isNotEmpty()) vm.goTo(page)
        }
    }

    // ...a automatyczne przewijanie prowadzi widok.
    LaunchedEffect(player.queueIndex) {
        val index = player.queueIndex
        if (index >= 0 && index < state.entries.size && index != pagerState.currentPage) {
            pagerState.animateScrollToPage(index)
        }
    }

    LaunchedEffect(player.trackId, player.durationMs) {
        if (player.durationMs > 0 && player.isFullDuration) vm.rememberDuration(player.trackId, player.durationMs)
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        if (state.entries.isEmpty()) {
            EmptyState(
                title = "Pusta playlista",
                body = "Udostępnij tu film z TikToka albo YouTube, żeby było co przewijać.",
                modifier = Modifier.fillMaxWidth().align(Alignment.Center),
            )
        } else {
            VerticalPager(state = pagerState, modifier = Modifier.fillMaxSize()) { page ->
                val entry = state.entries[page]
                val isCurrent = page == pagerState.settledPage
                FeedPage(
                    entry = entry,
                    position = page + 1,
                    total = state.entries.size,
                    playCount = effectivePlayCount(state.playlist, entry),
                    isCurrent = isCurrent,
                    isPlaying = player.isPlaying,
                    controllerAttached = player.controller != null,
                    positionMs = if (isCurrent) player.positionMs else 0L,
                    durationMs = if (isCurrent) player.durationMs else 0L,
                    onSeek = { player.controller?.seekTo(it) },
                    onTogglePlay = { PlayerConnection.togglePlayPause() },
                    onHoldSpeedStart = { PlayerConnection.setPlaybackSpeed(2f) },
                    onHoldSpeedEnd = { normalSpeed -> PlayerConnection.setPlaybackSpeed(normalSpeed) },
                    normalSpeedBeforeHold = player.speed,
                    attachPlayer = { view -> view.player = player.controller },
                    photos = photos[entry.track.id],
                )
            }
        }

        // Bez tego awaria zrodla wygladala jak zwykly czarny ekran i nie bylo wiadomo,
        // czy cos sie laduje, czy juz nic z tego nie bedzie.
        player.error?.let { message ->
            Column(
                Modifier
                    .align(Alignment.Center)
                    .fillMaxWidth()
                    .padding(24.dp)
                    .background(Color.Black.copy(alpha = 0.75f))
                    .padding(16.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = message,
                    color = Color.White,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Spacer(Modifier.height(12.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = { vm.retryCurrent(pagerState.settledPage) }) {
                        Text("Spróbuj ponownie")
                    }
                    if (pagerState.settledPage < state.entries.lastIndex) {
                        OutlinedButton(
                            onClick = { scope.launch { pagerState.animateScrollToPage(pagerState.settledPage + 1) } },
                        ) {
                            Text("Następny", color = Color.White)
                        }
                    }
                }
            }
        }

        val downloadState by vm.downloadState.collectAsStateWithLifecycle()
        DownloadProgressBar(
            state = downloadState,
            onDismiss = { vm.acknowledgeDownload() },
            modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding(),
        )

        Row(
            Modifier
                .align(Alignment.TopStart)
                .statusBarsPadding()
                .fillMaxWidth()
                .padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.Filled.ArrowBack, contentDescription = "Wróć", tint = Color.White)
            }
            Text(
                text = state.playlist?.name.orEmpty(),
                color = Color.White,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (player.speed != 1f) {
                Text(
                    text = "${formatSpeedShort(player.speed)}×",
                    color = MaterialTheme.colorScheme.primary,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(end = 4.dp),
                )
            }
            IconButton(onClick = {
                vm.loadAlbums()
                showDownload = true
            }) {
                // Zawsze zwykla strzalka. Bez oznaczenia "juz pobrane", bo apka
                // nie ma jak wiedziec, czy plik nadal lezy w galerii - a kazdy
                // zapis i tak ma tworzyc nowa kopie, ile razy zechcesz.
                Icon(Icons.Filled.Download, contentDescription = "Pobierz", tint = Color.White)
            }
            IconButton(onClick = { showSpeed = true }) {
                Icon(Icons.Filled.Speed, contentDescription = "Szybkość", tint = Color.White)
            }
            IconButton(onClick = { showLoopEditor = true }) {
                Icon(Icons.Filled.Repeat, contentDescription = "Pętla", tint = Color.White)
            }
            IconButton(onClick = { showAutoAdvance = true }) {
                Icon(Icons.Filled.Tune, contentDescription = "Przewijanie", tint = Color.White)
            }
            Box {
                IconButton(onClick = { showMenu = true }) {
                    Icon(Icons.Filled.MoreVert, contentDescription = "Więcej", tint = Color.White)
                }
                val entry = state.entries.getOrNull(pagerState.settledPage)
                DropdownMenu(expanded = showMenu && entry != null, onDismissRequest = { showMenu = false }) {
                    if (entry != null) {
                        DropdownMenuItem(
                            text = { Text("Otwórz w ${entry.track.source.label}") },
                            leadingIcon = { Icon(Icons.Filled.OpenInNew, null) },
                            onClick = {
                                showMenu = false
                                runCatching { uriHandler.openUri(entry.track.url) }
                            },
                        )
                        DropdownMenuItem(
                            text = { Text("Przenieś do playlisty…") },
                            leadingIcon = { Icon(Icons.Filled.DriveFileMove, null) },
                            onClick = { showMenu = false; showMove = true },
                        )
                        DropdownMenuItem(
                            text = { Text("Usuń z playlisty") },
                            leadingIcon = { Icon(Icons.Filled.Delete, null) },
                            onClick = {
                                showMenu = false
                                vm.remove(entry)
                                android.widget.Toast.makeText(context, "Usunięto z playlisty", android.widget.Toast.LENGTH_SHORT).show()
                            },
                        )
                    }
                }
            }
        }
    }

    val currentEntry: PlaylistEntry? = state.entries.getOrNull(pagerState.settledPage)
    val currentDurationMs = when {
        currentEntry == null -> 0L
        player.durationMs > 0 && player.isFullDuration -> player.durationMs
        // Odtwarzacz zna tylko dlugosc do konca segmentu; baza dostaje prawdziwa
        // dlugosc od serwisu, gdy tylko zrodlo ja pozna.
        else -> maxOf(player.durationMs, currentEntry.track.durationMs)
    }

    if (showMove && currentEntry != null) {
        MoveToPlaylistDialog(
            title = currentEntry.track.title,
            playlists = otherPlaylists,
            onPick = { target ->
                showMove = false
                scope.launch {
                    val moved = vm.moveTo(currentEntry, target.id)
                    val text = if (moved) "Przeniesiono do „${target.name}”" else "Był już w „${target.name}” — usunięto go stąd"
                    android.widget.Toast.makeText(context, text, android.widget.Toast.LENGTH_SHORT).show()
                }
            },
            onDismiss = { showMove = false },
        )
    }

    if (showLoopEditor && currentEntry != null) {
        LoopEditorSheet(
            initial = currentEntry.loop,
            durationMs = currentDurationMs,
            currentPositionMs = player.positionMs,
            canScopeToItem = true,
            hasOverride = currentEntry.item.hasLoopOverride,
            onSeek = { player.controller?.seekTo(it) },
            onSave = { points, _ ->
                vm.saveLoopPoints(currentEntry, points, pagerState.settledPage)
                showLoopEditor = false
            },
            onClearOverride = {
                vm.clearLoopOverride(currentEntry.item.id, pagerState.settledPage)
                showLoopEditor = false
            },
            onDismiss = { showLoopEditor = false },
        )
    }

    if (showAutoAdvance) {
        state.playlist?.let { playlist ->
            AutoAdvanceSheet(
                playlist = playlist,
                entries = state.entries,
                onSave = { updated ->
                    vm.savePlaylistSettings(updated, pagerState.settledPage)
                    showAutoAdvance = false
                },
                onItemCountChange = { itemId, count ->
                    vm.setItemPlayCount(itemId, count, pagerState.settledPage)
                },
                onPreviewItem = { index -> vm.goTo(index) },
                playerState = player,
                onDismiss = { showAutoAdvance = false },
            )
        }
    }

    if (showDownload && currentEntry != null) {
        val albums by vm.albums.collectAsStateWithLifecycle()
        val albumsLoading by vm.albumsLoading.collectAsStateWithLifecycle()
        DownloadSheet(
            track = currentEntry.track,
            durationMs = currentDurationMs,
            albums = albums,
            albumsLoading = albumsLoading,
            onConfirm = { album, startMs, endMs ->
                vm.download(currentEntry, album, startMs, endMs)
                showDownload = false
            },
            onDismiss = { showDownload = false },
        )
    }

    if (showSpeed) {
        SpeedSheet(
            initialSpeed = player.speed,
            onSpeedChange = { PlayerConnection.setPlaybackSpeed(it) },
            onDismiss = {
                showSpeed = false
                // Kazdy film pamieta swoja predkosc (zmiana filmu ustawia jego wlasna).
                currentEntry?.let { vm.saveSpeed(it, PlayerConnection.currentSpeed()) }
            },
        )
    }
}

@UnstableApi
@Composable
private fun FeedPage(
    entry: PlaylistEntry,
    position: Int,
    total: Int,
    playCount: Int?,
    isCurrent: Boolean,
    isPlaying: Boolean,
    controllerAttached: Boolean,
    positionMs: Long,
    durationMs: Long,
    onSeek: (Long) -> Unit,
    onTogglePlay: () -> Unit,
    onHoldSpeedStart: () -> Unit,
    onHoldSpeedEnd: (normalSpeed: Float) -> Unit,
    normalSpeedBeforeHold: Float,
    attachPlayer: (PlayerView) -> Unit,
    photos: List<String>?,
) {
    Box(
        Modifier
            .fillMaxSize()
            .background(Color.Black)
            .pointerInput(isCurrent) {
                if (!isCurrent) return@pointerInput
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    // Przytrzymanie dluzej niz 200ms = przyspieszenie na czas
                    // trzymania. Krotszy dotyk to zwykly tap (pauza/graj) i nie
                    // ma tu zadnego skoku predkosci - stad wyscig z timeoutem
                    // zamiast wprost polegac na onLongPress, ktory nie mowi, kiedy
                    // palec sie podnosi.
                    // false = gest przejal ktos inny (przesuniecie zdjecia albo
                    // feedu) - to nie byl tap, wiec nie pauzujemy.
                    val releasedEarly = withTimeoutOrNull(200) {
                        waitForUpOrCancellation() != null
                    }
                    if (releasedEarly == true) {
                        onTogglePlay()
                    } else if (releasedEarly == null) {
                        onHoldSpeedStart()
                        waitForUpOrCancellation()
                        onHoldSpeedEnd(normalSpeedBeforeHold)
                    }
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        // Tylko biezaca strona dostaje odtwarzacz - pozostale pokazuja miniature,
        // zeby nie bic sie o powierzchnie do rysowania.
        if (isCurrent && photos != null) {
            PhotoCarousel(photos, isPlaying, Modifier.fillMaxSize())
        } else if (isCurrent && controllerAttached) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { context ->
                    PlayerView(context).apply {
                        useController = false
                        setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING)
                        resizeMode = androidx.media3.ui.AspectRatioFrameLayout.RESIZE_MODE_FIT
                    }
                },
                update = attachPlayer,
                onRelease = { view -> view.player = null },
            )
        } else {
            AsyncImage(
                model = entry.track.thumbnailUrl,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (isCurrent && !isPlaying) {
            Box(
                Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.45f)),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Filled.PlayArrow,
                    contentDescription = "Graj",
                    tint = Color.White,
                    modifier = Modifier.size(44.dp),
                )
            }
        }

        Column(
            Modifier
                .align(Alignment.BottomStart)
                .navigationBarsPadding()
                .fillMaxWidth(),
        ) {
            // Pasek przewijania - wlasny obszar dotyku, wiec nie koliduje z
            // gestem pauzy/przyspieszenia na reszcie ekranu. Dziala tylko dla
            // biezacej strony, bo tylko ona zna prawdziwa pozycje odtwarzacza.
            if (isCurrent && durationMs > 0) {
                FeedSeekBar(positionMs = positionMs, durationMs = durationMs, onSeek = onSeek)
            }

            Column(
                Modifier
                    .fillMaxWidth()
                    .background(Color.Black.copy(alpha = 0.35f))
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = entry.track.title,
                    color = Color.White,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = "Film $position z $total" + if (playCount == null) " · w kółko" else " · ${playCount}×",
                    color = Color.White.copy(alpha = 0.6f),
                    style = MaterialTheme.typography.bodySmall,
                )
                entry.track.author?.let {
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = it,
                        color = Color.White.copy(alpha = 0.75f),
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

/**
 * Cienki pasek przewijania nad podpisem - tak jak w TikToku. Podczas
 * przeciagania pokazuje wlasna, plynna pozycje (bez tego suwak "skakalby"
 * z powrotem, zanim siec zdazy potwierdzic przewiniecie).
 */
@Composable
private fun FeedSeekBar(
    positionMs: Long,
    durationMs: Long,
    onSeek: (Long) -> Unit,
) {
    var scrubbing by remember { mutableFloatStateOf(-1f) }
    val fraction = if (scrubbing >= 0f) scrubbing else (positionMs.toFloat() / durationMs).coerceIn(0f, 1f)

    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
        Slider(
            value = fraction,
            onValueChange = { scrubbing = it },
            onValueChangeFinished = {
                if (scrubbing >= 0f) onSeek((scrubbing * durationMs).toLong())
                scrubbing = -1f
            },
            colors = SliderDefaults.colors(
                thumbColor = Color.White,
                activeTrackColor = Color.White,
                inactiveTrackColor = Color.White.copy(alpha = 0.35f),
            ),
            modifier = Modifier.fillMaxWidth().height(24.dp),
        )
        Row(Modifier.fillMaxWidth().padding(bottom = 2.dp), horizontalArrangement = Arrangement.SpaceBetween) {
            Text(
                formatTime((fraction * durationMs).toLong()),
                color = Color.White.copy(alpha = 0.85f),
                style = MaterialTheme.typography.labelSmall,
            )
            Text(
                formatTime(durationMs),
                color = Color.White.copy(alpha = 0.6f),
                style = MaterialTheme.typography.labelSmall,
            )
        }
    }
}

private fun formatSpeedShort(speed: Float): String =
    if (speed == speed.toInt().toFloat()) "${speed.toInt()}" else "%.1f".format(speed)
