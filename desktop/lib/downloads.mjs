// Pobieranie filmow na dysk: kolejka, nazwy plikow i spis tego, co juz pobrano.
//
// TikTok: plik, ktory Loopa i tak ma do odtwarzania (wpis ze zdjeciami to folder
// ze zdjeciami i muzyka). YouTube, czyli takze utwory ze Spotify: youtube-grab.mjs.
// Kazde zrodlo ma wlasna kolejke po jednym filmie naraz, wiec wolny TikTok nie
// blokuje muzyki, a pobieranie calej playlisty nie zatyka komputera.

import fs from 'node:fs';
import path from 'node:path';
import { DESKTOP_UA } from './net.mjs';
import { YouTubeRefused } from './youtube-grab.mjs';

const PART = /^\.loopa-[\w.-]+\.part(\.\d+)?$/;
const KEEP_JOBS = 300;

/** Nazwa, ktora przyjmie Windows: bez zakazanych znakow, kropek na koncu i nazw zastrzezonych. */
export function safeName(text, limit = 110) {
  let s = String(text ?? '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  s = [...s].slice(0, limit).join('').replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)) s = `_${s}`;
  return s || 'Film';
}

/** "Wykonawca - Tytul", chyba ze tytul juz zawiera wykonawce. */
export function nameOf(track) {
  const full = String(track.title ?? '').replace(/^♬\s*/, '').trim();
  // Hasztagi tylko zasmiecaja nazwe - zostaja, gdy opis sklada sie z samych hasztagow.
  const plain = track.source === 'tiktok' ? full.replace(/#[^\s#]+/g, ' ').replace(/(\s*\.){3,}\s*$/, '').trim() : full;
  const title = /[\p{L}\p{N}]/u.test(plain) ? plain : full;
  const author = String(track.author ?? '').replace(/^@/, '').replace(/ - Topic$/, '').trim();
  if (!author || title.toLowerCase().includes(author.toLowerCase())) return safeName(title);
  return safeName(`${author} - ${title}`);
}

/** Rozszerzenie po tym, co naprawde jest w pliku - TikTok nie zawsze podaje dobry typ. */
export function extensionOf(body, type, audio) {
  const head = body.subarray(0, 12);
  if (head.toString('latin1', 4, 8) === 'ftyp') return /^image\//.test(type) ? '.heic' : audio ? '.m4a' : '.mp4';
  if (head.toString('latin1', 0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return '.mp3';
  if (head[0] === 0xff && head[1] === 0xd8) return '.jpg';
  if (head[0] === 0x89 && head.toString('latin1', 1, 4) === 'PNG') return '.png';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return '.webp';
  return audio ? '.m4a' : '.mp4';
}

export class Downloads {
  constructor({ settingsFile, defaultFolder, media, grab, forgetStream, onChange }) {
    this.settingsFile = settingsFile;
    this.media = media;
    this.grab = grab;
    this.forgetStream = forgetStream;
    this.onChange = onChange;
    this.jobs = [];
    this.nextId = 1;
    this.running = new Set(); // zrodla, ktore wlasnie cos pobieraja
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    } catch {}
    this.folder = saved.folder || defaultFolder;
    this.files = saved.files ?? {}; // film + rodzaj + podfolder -> gotowy plik
    this.cleanUp();
  }

  save() {
    try {
      fs.writeFileSync(this.settingsFile, JSON.stringify({ folder: this.folder, files: this.files }));
    } catch {}
  }

  setFolder(folder) {
    this.folder = folder;
    this.save();
    this.changed();
  }

  /** Niedokonczone pliki po wylaczeniu komputera w trakcie pobierania. */
  cleanUp() {
    const sweep = (dir, deeper) => {
      let list = [];
      try {
        list = fs.readdirSync(dir, { withFileTypes: true });
      } catch {}
      for (const f of list) {
        if (f.isFile() && PART.test(f.name)) fs.rmSync(path.join(dir, f.name), { force: true });
        else if (deeper && f.isDirectory()) sweep(path.join(dir, f.name), false);
      }
    };
    sweep(this.folder, true);
  }

  // ---------- kolejka ----------

  key(trackId, kind, subfolder) {
    return [trackId, kind, subfolder ?? '', this.folder].join('|');
  }

  existing(key) {
    const file = this.files[key];
    return file && fs.existsSync(file) ? file : null;
  }

  /** Dodaje filmy do kolejki; te, ktore juz leza pobrane w tym samym miejscu, pomija. */
  add(tracks, { kind = 'video', subfolder = null } = {}) {
    const sub = subfolder ? safeName(subfolder, 80) : null;
    let added = 0;
    let skipped = 0;
    let existing = null;
    for (const track of tracks) {
      const what = track.source === 'youtube' ? kind : 'video';
      const key = this.key(track.id, what, sub);
      const ready = this.existing(key);
      const waiting = this.jobs.some((j) => j.key === key && (j.state === 'queued' || j.state === 'working'));
      if (ready || waiting) {
        skipped += 1;
        existing ??= ready;
        continue;
      }
      this.jobs = this.jobs.filter((j) => j.key !== key); // ponawiany film nie dubluje sie na liscie
      this.jobs.push({
        id: this.nextId++, key, track, kind: what, source: track.source, folder: sub ? path.join(this.folder, sub) : this.folder,
        state: 'queued', progress: 0, file: null, error: null, controller: new AbortController(),
      });
      added += 1;
    }
    while (this.jobs.length > KEEP_JOBS) {
      const i = this.jobs.findIndex((j) => j.state !== 'queued' && j.state !== 'working');
      if (i < 0) break;
      this.jobs.splice(i, 1);
    }
    this.changed();
    this.pump();
    return { added, skipped, existing };
  }

  pump() {
    for (const source of ['tiktok', 'youtube']) {
      if (this.running.has(source)) continue;
      const job = this.jobs.find((j) => j.state === 'queued' && j.source === source);
      if (!job) continue;
      this.running.add(source);
      this.run(job).finally(() => {
        this.running.delete(source);
        this.changed();
        this.pump();
      });
    }
  }

  async run(job) {
    job.state = 'working';
    this.changed();
    const onProgress = (p) => {
      if (p - job.progress < 0.01) return;
      job.progress = p;
      this.changed();
    };
    try {
      fs.mkdirSync(job.folder, { recursive: true });
      job.file = job.source === 'youtube' ? await this.fromYouTube(job, onProgress) : await this.fromTikTok(job, onProgress);
      job.state = 'done';
      job.progress = 1;
      this.files[job.key] = job.file;
      this.save();
    } catch (e) {
      job.state = job.controller.signal.aborted ? 'cancelled' : 'error';
      job.error = explain(e, job.folder);
      // YouTube odmowil w ogole - pytanie go o kolejne filmy tylko pogorszy sprawe.
      if (e instanceof YouTubeRefused) {
        for (const j of this.jobs) if (j.source === 'youtube' && j.state === 'queued') Object.assign(j, { state: 'error', error: job.error });
      }
    }
  }

  cancel(id) {
    for (const j of this.jobs) {
      if (id !== null && j.id !== id) continue;
      if (j.state === 'queued') j.state = 'cancelled';
      if (j.state === 'working') j.controller.abort();
    }
    this.changed();
  }

  retry(id) {
    const j = this.jobs.find((x) => x.id === id);
    if (!j || (j.state !== 'error' && j.state !== 'cancelled')) return;
    Object.assign(j, { state: 'queued', progress: 0, error: null, controller: new AbortController() });
    this.changed();
    this.pump();
  }

  /** Czysci z listy to, co skonczone; pliki zostaja na dysku. */
  clearFinished() {
    this.jobs = this.jobs.filter((j) => j.state === 'queued' || j.state === 'working');
    this.changed();
  }

  fileOf(id) {
    const file = this.jobs.find((j) => j.id === id)?.file;
    return file && fs.existsSync(file) ? file : null;
  }

  // ---------- zapis ----------

  partFile(job) {
    return path.join(job.folder, `.loopa-${process.pid}-${job.id}.part`);
  }

  /** Wolna nazwa: "Film.mp4", a gdy zajeta - "Film (2).mp4". */
  freePath(folder, name, ext) {
    for (let n = 1; ; n++) {
      const file = path.join(folder, `${name}${n > 1 ? ` (${n})` : ''}${ext}`);
      if (!fs.existsSync(file)) return file;
    }
  }

  async fromYouTube(job, onProgress) {
    const part = await this.grab({ videoId: job.track.sourceId, kind: job.kind, file: this.partFile(job), onProgress, signal: job.controller.signal });
    const file = this.freePath(job.folder, nameOf(job.track), job.kind === 'audio' ? '.m4a' : '.mp4');
    fs.renameSync(part, file);
    return file;
  }

  async fromTikTok(job, onProgress) {
    const { signal } = job.controller;
    const sound = String(job.track.sourceId).startsWith('music_');
    const options = { onProgress, signal, needImages: !sound };
    const got = await this.media.whole(job.track.id, options).catch((e) => {
      if (signal.aborted) throw e;
      this.forgetStream(job.track.id); // adres mogl wygasnac - jeszcze raz ze swiezym
      return this.media.whole(job.track.id, options);
    });
    const name = nameOf(job.track);
    // Sam dzwiek ma w "zdjeciach" tylko swoja okladke - zapisujemy sam plik muzyki.
    if (!got.images.length || sound) return this.write(job, job.folder, name, extensionOf(got.body, got.type, sound), got.body);

    const pictures = [];
    for (const url of got.images) {
      const r = await fetch(url, { headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://www.tiktok.com/' }, signal });
      if (!r.ok) throw new Error(`TikTok nie oddał zdjęcia (${r.status}).`);
      pictures.push({ body: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') || 'image/jpeg' });
      onProgress(Math.min(0.99, pictures.length / got.images.length));
    }
    const folder = this.freePath(job.folder, name, '');
    fs.mkdirSync(folder, { recursive: true });
    for (const [i, p] of pictures.entries()) await this.write(job, folder, String(i + 1).padStart(2, '0'), extensionOf(p.body, p.type, false), p.body);
    await this.write(job, folder, 'Dźwięk', extensionOf(got.body, got.type, true), got.body);
    return folder;
  }

  async write(job, folder, name, ext, body) {
    const part = this.partFile(job);
    try {
      await fs.promises.writeFile(part, body);
      const file = this.freePath(folder, name, ext);
      fs.renameSync(part, file);
      return file;
    } catch (e) {
      fs.rmSync(part, { force: true });
      throw e;
    }
  }

  // ---------- dla okna ----------

  snapshot() {
    return {
      folder: this.folder,
      jobs: this.jobs.map((j) => ({
        id: j.id, trackId: j.track.id, title: j.track.title, author: j.track.author, thumbnailUrl: j.track.thumbnailUrl,
        kind: j.kind, state: j.state, progress: j.progress, error: j.error,
      })),
    };
  }

  /** Najwyzej kilka razy na sekunde - postep zmienia sie czesciej, niz da sie zauwazyc. */
  changed() {
    this.timer ??= setTimeout(() => {
      this.timer = null;
      this.onChange(this.snapshot());
    }, 150);
  }
}

function explain(e, folder) {
  if (e?.code === 'ENOSPC') return 'Brak miejsca na dysku.';
  if (['EPERM', 'EACCES', 'ENOENT', 'EROFS'].includes(e?.code)) return `Nie mogę zapisać w folderze ${folder}.`;
  return String(e?.message ?? e);
}
