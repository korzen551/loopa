// Pobieranie na dysk - przyciski, lista pobranych i powiadomienia.
// Sama robota jest w lib/downloads.mjs.

import { icon } from './icons.js';

const api = window.loopa;
const $ = (sel, root = document) => root.querySelector(sel);

let ui = null; // { openModal, toast, esc } z app.js
let current = { folder: '', jobs: [] };
let seen = new Map(); // id -> stan, zeby zauwazyc, co sie wlasnie skonczylo
let finished = []; // skonczone od ostatniego powiadomienia
let list = null; // otwarta lista pobranych

const active = (j) => j.state === 'queued' || j.state === 'working';

/** 1 film, 2 filmy, 5 filmow, 22 filmy. */
function films(n) {
  if (n === 1) return '1 film';
  const few = n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14);
  return `${n} ${few ? 'filmy' : 'filmów'}`;
}

const folderRow = () => `<div class="folder-row"><span class="path" title="${ui.esc(current.folder)}">${ui.esc(current.folder)}</span><button class="mini" data-folder="change">Zmień folder</button></div>`;

/** "Zmien folder" dziala tak samo w kazdym okienku. */
function wireFolder(modal) {
  modal.addEventListener('click', async (e) => {
    if (e.target.closest('[data-folder="change"]')) {
      current.folder = await api.downloadChooseFolder();
      const path = $('.folder-row .path', modal);
      if (path) path.textContent = path.title = current.folder;
    }
  });
}

/** TikTok jest tylko w jednej postaci, wiec rusza od razu; przy YouTube pytamy, czy sam dzwiek. */
export function downloadTrack(track) {
  if (track.source !== 'youtube') return start([track], {});
  ui.openModal(
    `<h3>Pobierz</h3><div class="sub">${ui.esc(track.title)}</div>
     <div class="pick">
       <button data-kind="video">Film<small>MP4, do 1080p</small></button>
       <button data-kind="audio">Sam dźwięk<small>M4A, do słuchania</small></button>
     </div>
     ${folderRow()}
     <div class="foot"><button class="btn" data-close>Anuluj</button></div>`,
    (modal, close) => {
      wireFolder(modal);
      modal.addEventListener('click', (e) => {
        const kind = e.target.closest('[data-kind]')?.dataset.kind;
        if (!kind) return;
        close();
        start([track], { kind });
      });
    },
  );
}

/** Cala playlista - do podfolderu z jej nazwa. */
export function downloadAll(tracks, playlistName) {
  if (!tracks.length) return;
  const youtube = tracks.some((t) => t.source === 'youtube');
  ui.openModal(
    `<h3>Pobierz wszystko</h3>
     <div class="sub">${films(tracks.length)}${playlistName ? ` z „${ui.esc(playlistName)}” — trafią do osobnego folderu.` : '.'} To, co już jest tam pobrane, zostanie pominięte.</div>
     ${youtube ? `<label class="check"><input type="checkbox" id="audio-only"><span class="grow">Z YouTube'a sam dźwięk<small>dla muzyki, np. playlist ze Spotify</small></span></label>` : ''}
     ${folderRow()}
     <div class="foot"><button class="btn" data-close>Anuluj</button><button class="btn primary" id="start">Pobierz</button></div>`,
    (modal, close) => {
      wireFolder(modal);
      $('#start', modal).addEventListener('click', () => {
        const kind = $('#audio-only', modal)?.checked ? 'audio' : 'video';
        close();
        start(tracks, { kind, subfolder: playlistName });
      });
    },
  );
}

async function start(tracks, options) {
  const r = await api.download(tracks.map((t) => t.id), options);
  if (r.added) ui.toast(tracks.length === 1 ? 'Pobieram…' : `Pobieram ${films(r.added)}${r.skipped ? ` (${r.skipped} już było)` : ''}`);
  else if (tracks.length === 1) ui.toast(r.existing ? 'Ten film jest już pobrany' : 'Ten film już się pobiera');
  else ui.toast('Wszystko jest już pobrane');
}

// ---------- pasek w menu i powiadomienia ----------

function update(snapshot) {
  current = snapshot;
  const { jobs } = snapshot;
  for (const j of jobs) {
    const before = seen.get(j.id);
    if ((j.state === 'done' || j.state === 'error') && before && before !== j.state) finished.push(j);
  }
  seen = new Map(jobs.map((j) => [j.id, j.state]));

  const working = jobs.filter(active);
  const button = $('#downloads-button');
  button.hidden = !jobs.length;
  if (working.length) {
    // Postep calej paczki: skonczone licza sie w calosci, biezace w swojej czesci.
    const batch = working.length + finished.length;
    const part = (finished.length + working.reduce((sum, j) => sum + j.progress, 0)) / batch;
    button.dataset.state = 'working';
    $('.sync-text', button).textContent = batch === 1 ? `Pobieranie · ${Math.round(part * 100)}%` : `Pobieranie ${finished.length + 1} z ${batch}`;
    $('.downloads-line i', button).style.width = `${part * 100}%`;
  } else {
    const failed = jobs.filter((j) => j.state === 'error').length;
    button.dataset.state = failed ? 'error' : 'ok';
    $('.sync-text', button).textContent = failed ? `Pobieranie: ${failed} się nie udało` : `Pobrane (${jobs.filter((j) => j.state === 'done').length})`;
    announce();
  }
  if (list) renderList();
}

/** Jedno powiadomienie na koniec, a nie po kazdym filmie z playlisty. */
function announce() {
  if (!finished.length) return;
  const done = finished.filter((j) => j.state === 'done');
  const failed = finished.filter((j) => j.state === 'error');
  finished = [];
  if (done.length === 1 && !failed.length) return ui.toast(`Pobrano: ${done[0].title}`, { label: 'Pokaż w folderze', run: () => api.downloadShow(done[0].id) });
  if (failed.length === 1 && !done.length) return ui.toast(`Nie pobrano: ${failed[0].error}`, { label: 'Szczegóły', run: openList });
  ui.toast(`Pobrano ${films(done.length)}${failed.length ? `, nie udało się: ${failed.length}` : ''}`, { label: 'Pokaż', run: openList });
}

// ---------- lista pobranych ----------

function describe(j) {
  const kind = j.kind === 'audio' ? 'Sam dźwięk · ' : '';
  if (j.state === 'queued') return `${kind}Czeka w kolejce`;
  if (j.state === 'working') return `${kind}${Math.round(j.progress * 100)}%`;
  if (j.state === 'done') return `${kind}Pobrano`;
  return j.state === 'cancelled' ? 'Anulowano' : j.error;
}

function renderList() {
  const box = $('.jobs', list);
  // To, co sie dzieje teraz, na gorze; potem najnowsze.
  const jobs = [...current.jobs.filter(active), ...current.jobs.filter((j) => !active(j)).reverse()];
  box.innerHTML = jobs.length
    ? jobs
        .map((j) => {
          const button = active(j) ? ['cancel', 'close', 'Anuluj'] : j.state === 'done' ? ['show', 'folder', 'Pokaż w folderze'] : ['retry', 'repeat', 'Spróbuj ponownie'];
          return `<div class="job" data-state="${j.state}">
            <span class="job-thumb" style="${j.thumbnailUrl ? `background-image:url('${ui.esc(j.thumbnailUrl)}')` : ''}"></span>
            <span class="job-meta"><div class="job-title">${ui.esc(j.title)}</div><div class="job-state">${ui.esc(describe(j))}</div>
              ${j.state === 'working' ? `<div class="job-line"><i style="width:${j.progress * 100}%"></i></div>` : ''}</span>
            <button data-job="${button[0]}" data-id="${j.id}" title="${button[2]}">${icon(button[1])}</button>
          </div>`;
        })
        .join('')
    : '<div class="sub">Lista jest pusta. Pobrane pliki dalej leżą w folderze.</div>';
  $('#cancel-all', list).hidden = !current.jobs.some(active);
  $('#clear', list).hidden = current.jobs.some(active) || !current.jobs.length;
}

function openList() {
  ui.openModal(
    `<h3>Pobieranie</h3>${folderRow()}<div class="jobs"></div>
     <div class="foot"><button class="btn" id="cancel-all">Anuluj wszystko</button><button class="btn" id="clear">Wyczyść listę</button><span class="spacer"></span><button class="btn" id="open-folder">Otwórz folder</button><button class="btn primary" data-close>Gotowe</button></div>`,
    (modal) => {
      list = modal;
      wireFolder(modal);
      renderList();
      $('.jobs', modal).addEventListener('click', async (e) => {
        const b = e.target.closest('[data-job]');
        if (!b) return;
        const id = Number(b.dataset.id);
        if (b.dataset.job === 'cancel') api.downloadCancel(id);
        else if (b.dataset.job === 'retry') api.downloadRetry(id);
        else if (!(await api.downloadShow(id))) ui.toast('Tego pliku już nie ma — ktoś go przeniósł albo usunął');
      });
      $('#cancel-all', modal).addEventListener('click', () => api.downloadCancel(null));
      $('#clear', modal).addEventListener('click', () => api.downloadClear());
      $('#open-folder', modal).addEventListener('click', () => api.downloadOpenFolder());
    },
  );
}

export function initDownloads(tools) {
  ui = tools;
  api.onDownloads(update);
  api.downloads().then(update);
  $('#downloads-button').addEventListener('click', openList);
}
