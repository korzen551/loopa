// Sklada zwykly plik MP4 z kawalkow, ktore dostaje odtwarzacz YouTube'a.
//
// Obraz i dzwiek przychodza osobno, w malych kawalkach (moof + mdat). Tu trafiaja
// do jednego pliku bez ponownego kodowania - jakosc zostaje co do bitu ta sama,
// a zlozenie trwa tyle, co zapis na dysk. Dane ida od razu na dysk, w pamieci
// zostaje tylko spis klatek, wiec wielogodzinny film tez sie zmiesci.

import fs from 'node:fs';

const u32 = (...values) => {
  const b = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => b.writeUInt32BE(v >>> 0, i * 4));
  return b;
};

const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};

/** Pudelka MP4 lezace obok siebie w [b]: typ, tresc (bez naglowka) i calosc. */
function* boxes(b) {
  let o = 0;
  while (o + 8 <= b.length) {
    let size = b.readUInt32BE(o);
    let head = 8;
    if (size === 1 && o + 16 <= b.length) {
      size = Number(b.readBigUInt64BE(o + 8));
      head = 16;
    } else if (size === 0) {
      size = b.length - o;
    }
    if (size < head || o + size > b.length) return;
    yield { type: b.toString('latin1', o + 4, o + 8), body: b.subarray(o + head, o + size), raw: b.subarray(o, o + size) };
    o += size;
  }
}

const boxSize = (b) => (b.readUInt32BE(0) === 1 ? Number(b.readBigUInt64BE(8)) : b.readUInt32BE(0));

const child = (b, type) => {
  for (const x of boxes(b)) if (x.type === type) return x;
  return null;
};

const path = (b, ...types) => types.reduce((at, type) => at && child(at.body, type), { body: b });

/** Opis sciezki z naglowka (moov): zegar, kodek i wartosci domyslne kawalkow. */
function parseInit(moov) {
  const trak = child(moov, 'trak');
  const mdhd = path(trak.body, 'mdia', 'mdhd').body;
  const v1 = mdhd[0] === 1;
  const tkhd = child(trak.body, 'tkhd').body;
  const minf = path(trak.body, 'mdia', 'minf').body;
  const elst = path(trak.body, 'edts', 'elst')?.body;
  const trex = path(moov, 'mvex', 'trex')?.body;
  return {
    timescale: mdhd.readUInt32BE(v1 ? 20 : 12),
    language: Buffer.from(mdhd.subarray(v1 ? 32 : 20, v1 ? 34 : 22)),
    matrixAndSize: Buffer.from(tkhd.subarray(tkhd.length - 44)),
    // Film z klatkami "do przodu" zaczyna sie chwile po zerze - bez tego obraz rozjechalby sie z dzwiekiem.
    mediaTime: elst ? (elst[0] === 1 ? Number(elst.readBigInt64BE(16)) : elst.readInt32BE(12)) : null,
    hdlr: Buffer.from(path(trak.body, 'mdia', 'hdlr').raw),
    header: Buffer.from((child(minf, 'vmhd') ?? child(minf, 'smhd')).raw),
    dinf: Buffer.from(child(minf, 'dinf').raw),
    entry: Buffer.from(path(minf, 'stbl', 'stsd').body.subarray(8)),
    defaults: trex ? { duration: trex.readUInt32BE(12), size: trex.readUInt32BE(16), flags: trex.readUInt32BE(20) } : { duration: 0, size: 0, flags: 0 },
  };
}

/** Spis klatek jednego kawalka; [dataAt] to miejsce klatek w tresci mdat. */
function parseFragment(moof, defaults) {
  const traf = path(moof.body, 'traf').body;
  const tfhd = child(traf, 'tfhd').body;
  const flags = tfhd.readUInt32BE(0) & 0xffffff;
  let o = 8 + (flags & 0x1 ? 8 : 0) + (flags & 0x2 ? 4 : 0);
  const d = { ...defaults };
  if (flags & 0x8) { d.duration = tfhd.readUInt32BE(o); o += 4; }
  if (flags & 0x10) { d.size = tfhd.readUInt32BE(o); o += 4; }
  if (flags & 0x20) d.flags = tfhd.readUInt32BE(o);
  const tfdt = child(traf, 'tfdt').body;
  const start = tfdt[0] === 1 ? Number(tfdt.readBigUInt64BE(4)) : tfdt.readUInt32BE(4);

  const durations = [];
  const sizes = [];
  const shifts = [];
  const keys = [];
  let dataAt = null;
  for (const { type, body } of boxes(traf)) {
    if (type !== 'trun') continue;
    const f = body.readUInt32BE(0) & 0xffffff;
    const count = body.readUInt32BE(4);
    let p = 8;
    if (f & 0x1) {
      if (dataAt === null) dataAt = body.readInt32BE(p) - moof.raw.length - 8;
      p += 4;
    }
    const first = f & 0x4 ? body.readUInt32BE(p) : null;
    if (f & 0x4) p += 4;
    for (let i = 0; i < count; i++) {
      let sampleFlags = i === 0 && first !== null ? first : d.flags;
      if (f & 0x100) { durations.push(body.readUInt32BE(p)); p += 4; } else durations.push(d.duration);
      if (f & 0x200) { sizes.push(body.readUInt32BE(p)); p += 4; } else sizes.push(d.size);
      if (f & 0x400) { sampleFlags = body.readUInt32BE(p); p += 4; }
      if (f & 0x800) { shifts.push(body.readInt32BE(p)); p += 4; } else shifts.push(0);
      keys.push(sampleFlags & 0x10000 ? 0 : 1);
    }
  }
  return {
    start,
    end: start + durations.reduce((a, b) => a + b, 0),
    dataAt: dataAt ?? 0,
    bytes: sizes.reduce((a, b) => a + b, 0),
    durations: Uint32Array.from(durations),
    sizes: Uint32Array.from(sizes),
    shifts: Int32Array.from(shifts),
    keys: Uint8Array.from(keys),
  };
}

/** Jedna sciezka (obraz albo dzwiek): przyjmuje bajty tak, jak dostaje je odtwarzacz. */
class Mp4Track {
  constructor(file) {
    this.file = file;
    this.reset();
    this.init = null;
    this.entries = []; // opisy kodeka - wiecej niz jeden, gdy jakosc zmienila sie w trakcie
    this.entry = 0;
    this.fragments = new Map(); // poczatek kawalka -> kawalek
    this.covered = 0;
  }

  push(data) {
    // Kawalek obrazu przychodzi w setkach porcji - skladamy go dopiero, gdy jest caly.
    this.pending.push(Buffer.from(data));
    this.waiting += data.length;
    if (this.waiting < this.need) return;
    const all = Buffer.concat(this.pending);
    let used = 0;
    for (const b of boxes(all)) {
      used += b.raw.length;
      if (b.type === 'moov') this.start(b.body);
      else if (b.type === 'moof') this.moof = { raw: Buffer.from(b.raw), body: Buffer.from(b.body) };
      else if (b.type === 'mdat' && this.moof && this.init) this.add(b.body);
    }
    const rest = Buffer.from(all.subarray(used));
    this.pending = rest.length ? [rest] : [];
    this.waiting = rest.length;
    this.need = rest.length >= 16 ? boxSize(rest) : 16;
  }

  /** Odtwarzacz przeskoczyl - urwany kawalek przyjdzie jeszcze raz od poczatku. */
  reset() {
    this.pending = [];
    this.waiting = 0;
    this.need = 8;
    this.moof = null;
  }

  start(moov) {
    this.init = parseInit(moov);
    this.timescale ??= this.init.timescale;
    let i = this.entries.findIndex((e) => e.equals(this.init.entry));
    if (i < 0) i = this.entries.push(this.init.entry) - 1;
    this.entry = i;
    this.first ??= this.init;
  }

  add(mdat) {
    const f = parseFragment(this.moof, this.init.defaults);
    this.moof = null;
    // Inny zegar po zmianie jakosci - sprowadzamy czasy do pierwszego.
    const k = this.timescale / this.init.timescale;
    if (k !== 1) {
      f.start = Math.round(f.start * k);
      f.end = Math.round(f.end * k);
      f.durations = f.durations.map((v) => Math.round(v * k));
      f.shifts = f.shifts.map((v) => Math.round(v * k));
    }
    if (this.fragments.has(f.start) || !f.sizes.length) return;
    f.entry = this.entry;
    f.at = this.file.append(mdat.subarray(f.dataAt, f.dataAt + f.bytes));
    this.fragments.set(f.start, f);
    this.sorted = null;
    this.measure();
  }

  list() {
    this.sorted ??= [...this.fragments.values()].sort((a, b) => a.start - b.start);
    return this.sorted;
  }

  /** Dokad (w sekundach) mamy film bez zadnej dziury od poczatku. */
  measure() {
    const slack = this.timescale / 10;
    let end = 0;
    for (const f of this.list()) {
      if (f.start > end + slack) break;
      end = Math.max(end, f.end);
    }
    this.covered = end / this.timescale;
  }

  trak(id, large) {
    const list = this.list();
    const { first, timescale } = this;
    const stts = [];
    const ctts = [];
    const stss = [];
    const stsc = [];
    const offsets = [];
    const sizes = [];
    let n = 0;
    let total = 0;
    const run = (table, value) => {
      const last = table.at(-1);
      if (last && last[1] === value) last[0] += 1;
      else table.push([1, value]);
    };
    list.forEach((f, c) => {
      // Ostatnia klatka kawalka trwa dokladnie do poczatku nastepnego.
      const gap = c + 1 < list.length ? list[c + 1].start - f.end : 0;
      offsets.push(f.at);
      const same = stsc.at(-1);
      if (!same || same[1] !== f.sizes.length || same[2] !== f.entry + 1) stsc.push([c + 1, f.sizes.length, f.entry + 1]);
      for (let i = 0; i < f.sizes.length; i++) {
        n += 1;
        const duration = Math.max(0, f.durations[i] + (i === f.sizes.length - 1 ? gap : 0));
        total += duration;
        run(stts, duration);
        run(ctts, f.shifts[i]);
        if (f.keys[i]) stss.push(n);
        sizes.push(f.sizes[i]);
      }
    });
    const duration = Math.round((total / timescale) * 1000);
    const table = (rows, head = [0]) => u32(...head, rows.length, ...[].concat(...rows));
    const big = (rows) => {
      const b = Buffer.alloc(rows.length * (large ? 8 : 4));
      rows.forEach((v, i) => (large ? b.writeBigUInt64BE(BigInt(v), i * 8) : b.writeUInt32BE(v, i * 4)));
      return b;
    };
    const plain = (values) => {
      const b = Buffer.alloc(values.length * 4);
      values.forEach((v, i) => b.writeUInt32BE(v, i * 4));
      return b;
    };
    const signed = ctts.some(([, v]) => v < 0);
    const stbl = box('stbl',
      box('stsd', u32(0, this.entries.length), ...this.entries),
      box('stts', pairs(stts)),
      ...(ctts.some(([, v]) => v !== 0) ? [box('ctts', pairs(ctts, signed ? 0x01000000 : 0))] : []),
      ...(stss.length < n ? [box('stss', u32(0, stss.length), plain(stss))] : []),
      box('stsc', table(stsc)),
      box('stsz', u32(0, 0, n), plain(sizes)),
      box(large ? 'co64' : 'stco', u32(0, offsets.length), big(offsets)),
    );
    const longClock = Buffer.alloc(8);
    longClock.writeBigUInt64BE(BigInt(total));
    const mdhd = total > 0xffffffff
      ? box('mdhd', u32(0x01000000, 0, 0, 0, 0, timescale), longClock, first.language, Buffer.alloc(2))
      : box('mdhd', u32(0, 0, 0, timescale, total), first.language, Buffer.alloc(2));
    const edts = first.mediaTime === null ? [] : [box('edts', box('elst', u32(0, 1, duration, first.mediaTime, 0x00010000)))];
    return {
      duration,
      data: box('trak',
        // [44 bajty na koncu tkhd] macierz obrotu i rozmiar; przed nimi warstwa i glosnosc.
        box('tkhd', u32(3, 0, 0, id, 0, duration, 0, 0), u32(0, isAudio(first) ? 0x01000000 : 0), first.matrixAndSize),
        ...edts,
        box('mdia', mdhd, first.hdlr, box('minf', first.header, first.dinf, stbl)),
      ),
    };
  }
}

const isAudio = (init) => init.header.toString('latin1', 4, 8) === 'smhd';

/** Tabelki [ile razy, wartosc] - bez rozpakowywania tysiecy argumentow. */
function pairs(rows, versionFlags = 0) {
  const b = Buffer.alloc(8 + rows.length * 8);
  b.writeUInt32BE(versionFlags, 0);
  b.writeUInt32BE(rows.length, 4);
  rows.forEach(([count, value], i) => {
    b.writeUInt32BE(count, 8 + i * 8);
    b.writeUInt32BE(value >>> 0, 12 + i * 8);
  });
  return b;
}

const FTYP = { video: ['isom', 'isom', 'iso2', 'avc1', 'mp41'], audio: ['M4A ', 'M4A ', 'isom', 'mp42'] };

export class Mp4File {
  constructor(file, kind) {
    this.path = file;
    this.fd = fs.openSync(file, 'w');
    const [brand, ...compatible] = FTYP[kind];
    const ftyp = box('ftyp', Buffer.from(brand, 'latin1'), u32(0x200), Buffer.from(compatible.join(''), 'latin1'));
    fs.writeSync(this.fd, ftyp);
    this.mdatAt = ftyp.length;
    fs.writeSync(this.fd, Buffer.concat([u32(1), Buffer.from('mdat'), Buffer.alloc(8)])); // rozmiar dopisujemy na koncu
    this.size = ftyp.length + 16;
    this.tracks = [];
  }

  track() {
    const t = new Mp4Track(this);
    this.tracks.push(t);
    return t;
  }

  append(data) {
    const at = this.size;
    let done = 0;
    while (done < data.length) done += fs.writeSync(this.fd, data, done, data.length - done, at + done);
    this.size += data.length;
    return at;
  }

  /** Dopisuje spis tresci i zamyka plik - od tej chwili to zwykly MP4. */
  finish() {
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(this.size - this.mdatAt));
    fs.writeSync(this.fd, size, 0, 8, this.mdatAt + 8);
    const large = this.size > 0xffffffff;
    const traks = this.tracks.filter((t) => t.fragments.size).map((t, i) => t.trak(i + 1, large));
    const identity = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
    const mvhd = box('mvhd', u32(0, 0, 0, 1000, Math.max(...traks.map((t) => t.duration)), 0x10000, 0x01000000, 0, 0), identity, Buffer.alloc(24), u32(traks.length + 1));
    this.append(box('moov', mvhd, ...traks.map((t) => t.data)));
    this.close();
  }

  close() {
    if (this.fd !== null) fs.closeSync(this.fd);
    this.fd = null;
  }

  discard() {
    this.close();
    fs.rmSync(this.path, { force: true });
  }
}
