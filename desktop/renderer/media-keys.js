// Sterowanie z zewnatrz: sluchawki i glosniki Bluetooth, klawisze multimedialne
// na klawiaturze i okienko "teraz odtwarzane" w Windows. Wszystkie ida ta sama
// droga (Windows -> Chromium -> navigator.mediaSession), wiec nie trzeba nic
// robic pod konkretny model - wystarczy, ze urzadzenie wysyla zwykle
// "graj / pauza / nastepny / poprzedni".
//
// Windows pokazuje (i pozwala zatrzymac) tylko to, co Chromium uwaza za
// odtwarzanie. Dzwiek klipow leci przez Web Audio, a <video> jest wyciszone,
// czego Chromium nie liczy - Windows widzial wiec "wstrzymane", choc muzyka
// grala, a jego pauza trafiala w sam obraz. Dlatego razem z filmem gra tu cichy
// <audio>: nic nie slychac, ale Windows ma co pokazac i czym sterowac. Dziala
// tak samo dla YouTube'a, ktorego odtwarzacz siedzi w osobnej ramce.

const session = navigator.mediaSession;
let keeper = null;

/** 20 s ciszy w WAV (8 bitow, 8 kHz). Krotszych niz 5 s Chromium nie pokazuje. */
function silence() {
  const rate = 8000;
  const size = rate * 20;
  const view = new DataView(new ArrayBuffer(44 + size));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  text(36, 'data');
  view.setUint32(40, size, true);
  new Uint8Array(view.buffer, 44).fill(128);
  return URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }));
}

function handle(action, fn) {
  try {
    session.setActionHandler(action, fn);
  } catch {} // starszy Chromium nie zna tej akcji
}

/** [actions]: play, pause, seek(ms) - przyciski sluchawek i okienka Windows. */
export function initMediaKeys({ play, pause, seek }) {
  handle('play', play);
  handle('pause', pause);
  handle('stop', () => {
    pause();
    setTimeout(comeBack, 600);
  });
  handle('seekto', (d) => seek(d.seekTime * 1000));
}

/**
 * Po "stop" Windows skresla program z listy, wiec "graj" ze sluchawek juz by do
 * niego nie doszlo. Mgnienie cichego pliku wpisuje Loope z powrotem - wstrzymana.
 */
async function comeBack() {
  if (!keeper?.paused || session.playbackState === 'playing') return;
  await keeper.play().catch(() => {});
  setTimeout(() => session.playbackState !== 'playing' && keeper.pause(), 150);
}

/** Nastepny/poprzedni; null = koniec listy, Windows wyszarza przycisk. */
export function mediaNav(previous, next) {
  handle('previoustrack', previous);
  handle('nexttrack', next);
}

export function mediaInfo({ title, artist, album, artwork }) {
  session.metadata = new MediaMetadata({ title, artist, album, artwork: artwork ? [{ src: artwork }] : [] });
}

export function mediaState(playing, { position = 0, duration = 0, rate = 1 } = {}) {
  if (playing) {
    if (!keeper) {
      keeper = new Audio(silence());
      keeper.loop = true;
    }
    if (keeper.paused) keeper.play().catch(() => {});
  } else {
    keeper?.pause();
  }
  session.playbackState = playing ? 'playing' : 'paused';
  try {
    // Bez tego Windows pokazywalby czas cichego pliku zamiast filmu.
    if (duration > 0) session.setPositionState({ duration: duration / 1000, position: Math.min(Math.max(0, position), duration) / 1000, playbackRate: rate });
  } catch {}
}
