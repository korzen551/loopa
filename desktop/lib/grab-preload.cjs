// Dziala w ukrytym oknie pobierania (youtube-grab.mjs), w ramce z odtwarzaczem
// YouTube'a. Podglada, jakie kawalki filmu odtwarzacz dostaje, i oddaje ich
// kopie Loopa. Sam odtwarzacz dziala normalnie - nic mu nie podmieniamy poza
// tym, ze wybiera format MP4 (H.264 + AAC), ktory otworzy kazdy program.
const { contextBridge, ipcRenderer } = require('electron');

if (/(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname)) {
  const quality = new URLSearchParams(location.hash.slice(1)).get('quality') || 'hd1080';
  contextBridge.executeInMainWorld({
    func: (send, onSeek, wanted) => {
      const other = /vp0?9|vp8|av01|opus|vorbis|webm/i;
      const isTypeSupported = MediaSource.isTypeSupported.bind(MediaSource);
      MediaSource.isTypeSupported = (type) => !other.test(type) && isTypeSupported(type);
      const canPlayType = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = function (type) {
        return other.test(type) ? '' : canPlayType.call(this, type);
      };
      const caps = navigator.mediaCapabilities;
      const decodingInfo = caps.decodingInfo.bind(caps);
      caps.decodingInfo = async (c) =>
        other.test(`${c.video?.contentType} ${c.audio?.contentType}`) ? { supported: false, smooth: false, powerEfficient: false } : decodingInfo(c);

      // Reklama i film to osobne zrodla (MediaSource) - numerujemy je, zeby ich nie pomieszac.
      const sources = new WeakMap();
      const urls = new Map();
      const buffers = new WeakMap();
      let sourceCount = 0;
      let bufferCount = 0;
      const sourceId = (ms) => {
        if (!sources.has(ms)) sources.set(ms, ++sourceCount);
        return sources.get(ms);
      };
      const createObjectURL = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (o) => {
        const url = createObjectURL(o);
        if (o instanceof MediaSource) urls.set(url, sourceId(o));
        return url;
      };
      const addSourceBuffer = MediaSource.prototype.addSourceBuffer;
      MediaSource.prototype.addSourceBuffer = function (type) {
        const b = addSourceBuffer.call(this, type);
        buffers.set(b, ++bufferCount);
        send({ what: 'buffer', buffer: bufferCount, source: sourceId(this), type });
        return b;
      };
      const appendBuffer = SourceBuffer.prototype.appendBuffer;
      SourceBuffer.prototype.appendBuffer = function (data) {
        const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        send({ what: 'data', buffer: buffers.get(this), data: view.slice() });
        return appendBuffer.call(this, data);
      };
      const abort = SourceBuffer.prototype.abort;
      SourceBuffer.prototype.abort = function () {
        send({ what: 'abort', buffer: buffers.get(this) });
        return abort.call(this);
      };

      onSeek((seconds) => {
        const v = document.querySelector('video');
        if (v) v.currentTime = seconds;
      });
      setInterval(() => {
        const p = document.getElementById('movie_player');
        const v = document.querySelector('video');
        // Plansza zamiast filmu: usuniety, prywatny, bez zgody na osadzanie, prosba o logowanie.
        const error = document.querySelector('.ytp-error, .interstitialViewModelHost')?.innerText?.trim() || '';
        if (!p || !v) return send({ what: 'tick', error });
        try {
          p.setPlaybackQualityRange?.(wanted, wanted);
        } catch {}
        send({
          what: 'tick',
          error,
          source: urls.get(v.src) ?? 0,
          ad: p.classList.contains('ad-showing'),
          time: v.currentTime,
          duration: v.duration,
          seeking: v.seeking,
          ended: v.ended,
        });
      }, 150);
    },
    args: [(m) => ipcRenderer.send('grab', m), (fn) => ipcRenderer.on('grab:seek', (_e, seconds) => fn(seconds)), quality],
  });
}
