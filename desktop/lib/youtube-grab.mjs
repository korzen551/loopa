// Pobieranie z YouTube'a.
//
// YouTube nie oddaje plikow programom spoza swojego odtwarzacza (po chwili
// odcina pobieranie), wiec Loopa ich o to nie prosi. Zamiast tego wlacza film w
// ukrytym, wyciszonym oknie w tym samym oficjalnym odtwarzaczu, w ktorym filmy
// graja na co dzien, i zapisuje to, co ten odtwarzacz sam dostal. Odtwarzacz
// jest przesuwany na koniec tego, co juz pobral, wiec nie trzeba czekac, az
// film sie obejrzy: 4-minutowa piosenka to kilka sekund.

import { BrowserWindow, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ResolveError } from './net.mjs';
import { Mp4File } from './mp4.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Tyle czasu bez zadnego postepu = cos nie dziala. Reklama przed filmem sie w tym miesci. */
const STALL_MS = 60_000;
/** Koniec obrazu i dzwieku rzadko wypada co do klatki tam, gdzie koniec filmu. */
const TAIL_S = 0.35;
const LOOSE_TAIL_S = 2.5;

let grabSession = null;

/** Osobna sesja w pamieci: pobieranie nie zmienia ustawien YouTube'a w glownym oknie. */
function sessionFor() {
  if (!grabSession) {
    grabSession = session.fromPartition('loopa-grab');
    grabSession.setUserAgent(session.defaultSession.getUserAgent());
    grabSession.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  }
  return grabSession;
}

/** Blad, przy ktorym nie ma sensu pytac o kolejne filmy z kolejki. */
export class YouTubeRefused extends ResolveError {}

function explain(text) {
  const line = text.split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 2).join(' — ');
  if (/bot|robot/i.test(text)) return new YouTubeRefused('YouTube prosi teraz o potwierdzenie, że nie jesteś botem. Spróbuj za jakiś czas.');
  return new ResolveError(`YouTube nie odtworzył tego filmu: ${line}`);
}

/**
 * Zapisuje film do [file]. [kind] 'video' - obraz do 1080p z dzwiekiem (MP4),
 * 'audio' - sam dzwiek (M4A). Zwraca sciezke gotowego pliku.
 */
export async function grabYouTube(options) {
  const saved = await attempt(options, true);
  // Jakosc zmienila sie w trakcie - niektore programy gubia sie na takim pliku, wiec jeszcze raz od nowa.
  return saved ?? attempt(options, false);
}

function attempt({ origin, videoId, kind, file, onProgress, signal }, strict) {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      width: 1920,
      height: 1080,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(here, 'grab-preload.cjs'),
        session: sessionFor(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegrationInSubFrames: true, // skrypt podgladajacy musi dzialac w ramce odtwarzacza
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    // Wyciszone okno nie gra i nie pojawia sie w okienku multimediow Windows.
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    const outputs = new Map(); // zrodlo -> { file, video, audio }
    const buffers = new Map(); // bufor odtwarzacza -> sciezka w pliku (null = niepotrzebna)
    let finished = false;
    let best = 0;
    let movedAt = Date.now();
    let dataAt = Date.now();
    let seekAt = 0;
    let errorSince = 0;

    const end = (error, source) => {
      if (finished) return;
      finished = true;
      clearInterval(watchdog);
      signal.removeEventListener('abort', onAbort);
      if (!win.isDestroyed()) win.destroy();
      let mixed = false;
      for (const [id, out] of outputs) {
        try {
          if (error || id !== source) {
            out.file.discard();
            continue;
          }
          mixed = strict && out.video?.entries.length > 1;
          if (mixed) out.file.discard();
          else out.file.finish();
        } catch (e) {
          error ??= e;
          out.file.discard();
        }
      }
      if (error) return reject(error);
      // Kazde zrodlo pisze do wlasnego pliku; wlasciwy dostaje na koniec prosta nazwe.
      resolve(mixed ? null : outputs.get(source).file.path);
    };
    const onAbort = () => end(new Error('Anulowano.'));
    signal.addEventListener('abort', onAbort);
    const watchdog = setInterval(() => {
      if (Date.now() - movedAt > STALL_MS) end(new ResolveError('YouTube przestał przysyłać ten film. Spróbuj ponownie.'));
    }, 1000);

    const outputFor = (source) => {
      if (!outputs.has(source)) outputs.set(source, { file: new Mp4File(source === 1 ? file : `${file}.${source}`, kind), video: null, audio: null });
      return outputs.get(source);
    };

    const onTick = (m, frame) => {
      if (m.error) {
        errorSince ||= Date.now();
        if (Date.now() - errorSince > 1500) end(explain(m.error));
        return;
      }
      errorSince = 0;
      if (m.ad) return void (movedAt = Date.now()); // reklama leci do konca, jak zwykle
      const out = outputs.get(m.source);
      if (!out || !m.duration) return;
      if (!Number.isFinite(m.duration)) return end(new ResolveError('Transmisji na żywo nie da się pobrać.'));

      const tracks = [out.video, out.audio].filter(Boolean);
      if (!tracks.length) return;
      const covered = Math.min(...tracks.map((t) => t.covered));
      if (covered > best) {
        best = covered;
        movedAt = Date.now();
        onProgress(Math.min(0.99, covered / m.duration));
      }
      const complete = kind === 'audio' ? !!out.audio : tracks.length === 2;
      const quiet = Date.now() - dataAt > 4000;
      if (complete && covered >= m.duration - TAIL_S) return end(null, m.source);
      if (quiet && covered >= m.duration - LOOSE_TAIL_S) return end(null, m.source);
      if (m.seeking || Date.now() - seekAt < 300) return;
      // Do przodu, na koniec tego, co juz mamy; albo z powrotem, gdy po drodze zostala dziura.
      const ahead = covered - m.time > 6;
      const hole = covered < m.time - 1 && quiet;
      if (ahead || hole) {
        seekAt = Date.now();
        frame?.send('grab:seek', Math.max(0, covered - (ahead ? 2 : 0.5)));
      }
    };

    win.webContents.ipc.on('grab', (event, m) => {
      if (finished) return;
      try {
        if (m.what === 'tick') {
          onTick(m, event.senderFrame);
        } else if (m.what === 'buffer') {
          const role = m.type.startsWith('audio') ? 'audio' : 'video';
          const needed = m.type.includes('mp4') && (kind === 'video' || role === 'audio');
          const out = needed ? outputFor(m.source) : null;
          if (out) out[role] = out.file.track();
          buffers.set(m.buffer, out?.[role] ?? null);
        } else if (m.what === 'data') {
          dataAt = Date.now();
          buffers.get(m.buffer)?.push(m.data);
        } else if (m.what === 'abort') {
          buffers.get(m.buffer)?.reset();
        }
      } catch (e) {
        end(e);
      }
    });
    win.webContents.on('render-process-gone', () => end(new ResolveError('Okno pobierania padło. Spróbuj ponownie.')));
    win.loadURL(`${origin}/grab.html?v=${encodeURIComponent(videoId)}&q=${kind === 'audio' ? 'tiny' : 'hd1080'}`).catch((e) => end(e));
  });
}
