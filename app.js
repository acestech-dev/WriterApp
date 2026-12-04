const DB_NAME = 'WriterAppDB';
const DB_VERSION = 1;
const STORE_BOOKS = 'books';
const LEGACY_STORAGE_KEY = 'writerapp_books_v1';
const MIGRATION_FLAG_KEY = 'writerapp_idb_migrated_v1';

// Kosongkan agar otomatis mendeteksi repositori dari URL GitHub Pages (*.github.io/NamaRepo),
// atau isi manual seperti "username/WriterApp" jika memakai domain khusus.
const GITHUB_REPO_OVERRIDE = '';

const PALET_TOKOH = [
  '#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#10b981', '#14b8a6',
  '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#d946ef', '#ec4899'
];

const DRAG_ICON_SVG = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="3" y1="6" x2="13" y2="6"/><line x1="3" y1="10" x2="13" y2="10"/></svg>`;

const $ = (id) => document.getElementById(id);

let dbInstance = null;
let menggunakanFallbackStorage = false;
let sedangTerimaDariCloud = false;
let daftarBuku = [];
let warnaSampul = '#1e3a5f';
let coverBase64 = '';
let idBukuAktif = null;
let idBabAktif = null;
let tabWorkspaceAktif = 'tokoh';
let modeEditBuku = false;
let modeEditBab = false;
let warnaTokoh = '#ef4444';
let expandedTokohId = null;

// State Backup, Undo & Autocomplete
let pendingImportBooks = [];
let undoSnapshot = null;
let undoTimer = null;
let alurSaveTimer = null;
let acMatches = [];
let acIndex = 0;
let acTargetInfo = null;
let lastActiveEditor = null;

const bukuAktif = () => daftarBuku.find((b) => b.id === idBukuAktif);
const babAktif = () => bukuAktif()?.bab.find((bab) => bab.id === idBabAktif);

// ================= PENYESUAIAN TINGGI STICKY HEADER OTOMATIS =================
function perbaruiPosisiSticky() {
  const topbar = $('workspace-topbar');
  const tabs = $('workspace-tabs');
  if (!topbar || !tabs || $('view-workspace')?.classList.contains('hidden')) return;

  const hTopbar = topbar.offsetHeight || 57;
  const hTabs = tabs.offsetHeight || 41;
  document.documentElement.style.setProperty('--topbar-h', `${hTopbar}px`);
  document.documentElement.style.setProperty('--tabs-h', `${hTabs}px`);
  document.documentElement.style.setProperty('--ws-sticky-top', `${hTopbar + hTabs}px`);
}

window.addEventListener('resize', perbaruiPosisiSticky);

// ================= TOMBOL UNDUH APK DARI GITHUB RELEASES =================
async function inisialisasiTombolDownloadAPK() {
  const btn = $('btn-download-apk');
  if (!btn) return;

  const isAndroidAPK =
    (window.AndroidNative && typeof window.AndroidNative.saveTextFile === 'function') ||
    window.location.hostname === 'appassets.androidplatform.net';

  if (isAndroidAPK) {
    btn.classList.add('hidden');
    return;
  }

  let repoSlug = GITHUB_REPO_OVERRIDE.trim();
  if (!repoSlug && window.location.hostname.endsWith('.github.io')) {
    const owner = window.location.hostname.split('.')[0];
    const repo = window.location.pathname.split('/').filter(Boolean)[0];
    if (owner && repo) {
      repoSlug = `${owner}/${repo}`;
    }
  }

  if (!repoSlug) return;

  const fallbackReleasesUrl = `https://github.com/${repoSlug}/releases/latest`;
  btn.href = fallbackReleasesUrl;
  btn.classList.remove('hidden');

  try {
    const res = await fetch(`https://api.github.com/repos/${repoSlug}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (!res.ok) return;

    const release = await res.json();
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const apkAsset = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.apk'));

    if (apkAsset && apkAsset.browser_download_url) {
      btn.href = apkAsset.browser_download_url;
      btn.setAttribute('download', apkAsset.name);
      const versi = release.tag_name ? ` (${release.tag_name})` : '';
      btn.title = `Unduh ${apkAsset.name}${versi}`;
    } else if (release.html_url) {
      btn.href = release.html_url;
    }
  } catch {
    // Tetap gunakan fallbackReleasesUrl jika API GitHub sedang tidak dapat dijangkau
  }
}

// ================= LAPISAN PENYIMPANAN INDEXEDDB =================
function normalisasiBuku(b, idx = 0) {
  return {
    id: String(b.id || Date.now() + idx),
    judul: String(b.judul || 'Tanpa Judul'),
    status: b.status || 'Draft',
    targetKata: parseInt(b.targetKata, 10) || 1000,
    warna: b.warna || '#1e3a5f',
    cover: b.cover || '',
    blurb: b.blurb || '',
    catatanAlur: String(b.catatanAlur || ''),
    urutan: typeof b.urutan === 'number' ? b.urutan : idx,
    dibuatPada: b.dibuatPada || new Date().toISOString(),
    updatedAt: typeof b.updatedAt === 'number' ? b.updatedAt : Date.now(),
    tokoh: Array.isArray(b.tokoh)
      ? b.tokoh.map((t, tIdx) => ({
          id: String(t.id || `${Date.now()}_${tIdx}`),
          nama: String(t.nama || ''),
          warna: t.warna || '#ef4444',
          alias: Array.isArray(t.alias) ? t.alias.map(String) : []
        }))
      : [],
    istilah: Array.isArray(b.istilah)
      ? b.istilah.map((ist, iIdx) => ({
          id: String(ist.id || `${Date.now()}_${iIdx}`),
          kata: String(ist.kata || ''),
          keterangan: String(ist.keterangan || '')
        }))
      : [],
    bab: Array.isArray(b.bab)
      ? b.bab.map((bab, bIdx) => ({
          id: String(bab.id || `${Date.now()}_${bIdx}`),
          judul: String(bab.judul || `Bab ${bIdx + 1}`),
          targetKata: parseInt(bab.targetKata, 10) || 1000,
          status: bab.status || 'Draft',
          mode: bab.mode === 'normal' ? 'normal' : 'advance',
          outlines: Array.isArray(bab.outlines)
            ? bab.outlines.map((out, oIdx) => ({
                id: String(out.id || `${Date.now()}_${oIdx}`),
                judul: String(out.judul || ''),
                expanded: out.expanded !== false,
                paragraf: Array.isArray(out.paragraf) && out.paragraf.length ? out.paragraf.map(String) : ['']
              }))
            : [],
          teksFinal: String(bab.teksFinal || '')
        }))
      : []
  };
}

function bukaIndexedDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      return reject(new Error('IndexedDB tidak didukung browser ini.'));
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE_BOOKS)) {
        db.createObjectStore(STORE_BOOKS, { keyPath: 'id' });
      }
    };
    req.onsuccess = (e) => resolve(e.target.result);
    req.onerror = (e) => reject(e.target.error);
  });
}

function bacaSemuaDariIDB(db) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BOOKS, 'readonly');
    const store = tx.objectStore(STORE_BOOKS);
    const req = store.getAll();
    req.onsuccess = () => {
      const hasil = (req.result || [])
        .map((b, i) => normalisasiBuku(b, i))
        .sort((a, b) => a.urutan - b.urutan);
      resolve(hasil);
    };
    req.onerror = () => reject(req.error);
  });
}

function simpan() {
  daftarBuku.forEach((b, idx) => {
    b.urutan = idx;
    if (!sedangTerimaDariCloud) {
      b.updatedAt = Date.now();
    }
  });
  perbaruiStatusStorage();

  if (!sedangTerimaDariCloud && window.CloudSync) {
    window.CloudSync.schedulePushAll(daftarBuku);
  }

  if (dbInstance && !menggunakanFallbackStorage) {
    return new Promise((resolve) => {
      try {
        const tx = dbInstance.transaction(STORE_BOOKS, 'readwrite');
        const store = tx.objectStore(STORE_BOOKS);
        store.clear();
        daftarBuku.forEach((buku) => {
          store.put(buku);
        });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => {
          localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(daftarBuku));
          resolve(false);
        };
      } catch {
        localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(daftarBuku));
        resolve(false);
      }
    });
  } else {
    localStorage.setItem(LEGACY_STORAGE_KEY, JSON.stringify(daftarBuku));
    return Promise.resolve(true);
  }
}

function perbaruiStatusStorage() {
  const el = $('storage-status-text');
  if (!el) return;
  const bytes = new Blob([JSON.stringify(daftarBuku)]).size;
  const ukuran =
    bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / (1024 * 1024)).toFixed(2)} MB`;

  el.textContent = menggunakanFallbackStorage ? `Lokal (${ukuran})` : `IndexedDB (${ukuran})`;
}

async function inisialisasiAplikasi() {
  inisialisasiTombolDownloadAPK();

  try {
    dbInstance = await bukaIndexedDB();
    let booksIDB = await bacaSemuaDariIDB(dbInstance);

    const rawLegacy = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (booksIDB.length === 0 && rawLegacy) {
      try {
        const parsed = JSON.parse(rawLegacy);
        if (Array.isArray(parsed) && parsed.length > 0) {
          daftarBuku = parsed.map((b, i) => normalisasiBuku(b, i));
          await simpan();
          localStorage.removeItem(LEGACY_STORAGE_KEY);
          localStorage.setItem(MIGRATION_FLAG_KEY, 'true');
        } else {
          daftarBuku = [];
        }
      } catch {
        daftarBuku = [];
      }
    } else {
      daftarBuku = booksIDB;
    }
  } catch {
    menggunakanFallbackStorage = true;
    try {
      const raw = JSON.parse(localStorage.getItem(LEGACY_STORAGE_KEY));
      daftarBuku = Array.isArray(raw) ? raw.map((b, i) => normalisasiBuku(b, i)) : [];
    } catch {
      daftarBuku = [];
    }
  }

  perbaruiStatusStorage();
  renderRakBuku();
}

function tampilkanToastRak(pesan) {
  const el = $('notifikasi-rak');
  if (!el) return;
  el.textContent = pesan;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3500);
}

function tampilkanToastWorkspace(pesan, denganUndo = false) {
  const el = $('notifikasi-workspace');
  if (!el) return;
  clearTimeout(undoTimer);

  if (denganUndo && undoSnapshot) {
    el.innerHTML = `<span>${escapeHTML(pesan)}</span><button type="button" id="btn-undo-aksi" class="btn-undo-toast">Urungkan</button>`;
  } else {
    el.textContent = pesan;
  }

  el.classList.remove('hidden');
  undoTimer = setTimeout(() => {
    el.classList.add('hidden');
    undoSnapshot = null;
  }, 4200);
}

// ================= BACKUP, UNDUH & RESTORE JSON =================
function unduhFileTeks(namaFile, mimeType, isiTeks) {
  if (window.AndroidNative && typeof window.AndroidNative.saveTextFile === 'function') {
    window.AndroidNative.saveTextFile(namaFile, mimeType, isiTeks);
    return;
  }
  const blob = new Blob([isiTeks], { type: mimeType });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = namaFile;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function exportBackupJSON() {
  if (daftarBuku.length === 0) {
    tampilkanToastRak('Rak buku masih kosong, belum ada data untuk diekspor.');
    return;
  }

  const tanggal = new Date().toISOString().slice(0, 10);
  const payload = {
    app: 'WriterApp',
    version: 2,
    exportedAt: new Date().toISOString(),
    totalBuku: daftarBuku.length,
    books: daftarBuku
  };

  const namaFile = `WriterApp_Backup_${tanggal}.json`;
  unduhFileTeks(namaFile, 'application/json', JSON.stringify(payload, null, 2));
  tampilkanToastRak(`Berhasil mengekspor ${daftarBuku.length} buku (${namaFile}).`);
}

function prosesFileImportJSON(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    try {
      const data = JSON.parse(ev.target.result);
      const rawBooks = Array.isArray(data) ? data : Array.isArray(data?.books) ? data.books : null;

      if (!rawBooks || rawBooks.length === 0) {
        tampilkanToastRak('File JSON tidak berisi data buku WriterApp yang valid.');
        return;
      }

      pendingImportBooks = rawBooks.map((b, i) => normalisasiBuku(b, i));
      const totalBab = pendingImportBooks.reduce((acc, b) => acc + b.bab.length, 0);
      const totalTokoh = pendingImportBooks.reduce((acc, b) => acc + b.tokoh.length, 0);
      const tglExport = data?.exportedAt
        ? new Date(data.exportedAt).toLocaleString('id-ID')
        : 'Tidak tercatat';

      $('import-summary-info').innerHTML = `
        <strong>File:</strong> ${escapeHTML(file.name)}<br>
        <strong>Waktu Backup:</strong> ${escapeHTML(tglExport)}<br>
        <strong>Isi Data:</strong> ${pendingImportBooks.length} Buku &bull; ${totalBab} Bab &bull; ${totalTokoh} Tokoh
      `;
      $('modal-import-backup').classList.remove('hidden');
    } catch {
      tampilkanToastRak('Gagal membaca file. Pastikan file berformat JSON yang benar.');
    }
  };
  reader.readAsText(file);
}

async function terapkanImportBackup(mode) {
  if (!pendingImportBooks.length) return;

  if (mode === 'replace') {
    daftarBuku = pendingImportBooks.map((b, i) => normalisasiBuku(b, i));
  } else {
    const mapSaatIni = new Map(daftarBuku.map((b) => [b.id, b]));
    const bukuBaru = [];
    pendingImportBooks.forEach((b) => {
      if (mapSaatIni.has(b.id)) {
        mapSaatIni.set(b.id, b);
      } else {
        bukuBaru.push(b);
      }
    });
    daftarBuku = [...bukuBaru, ...Array.from(mapSaatIni.values())];
  }

  const jumlahDipulihkan = pendingImportBooks.length;
  pendingImportBooks = [];
  $('modal-import-backup').classList.add('hidden');
  $('input-import-json').value = '';

  await simpan();
  renderRakBuku();
  tampilkanToastRak(`Berhasil memulihkan ${jumlahDipulihkan} buku ke IndexedDB!`);
}

// ================= HELPER TEKS, ITALIC & WARNA TOKOH =================
function escapeHTML(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatKapital(teks) {
  return teks.trim().replace(/\s+/g, ' ').split(' ')
    .map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join(' ');
}

function stripItalicTags(teks) {
  return (teks || '').replace(/<\/?i>/gi, '');
}

function hitungKata(teks) {
  const bersih = stripItalicTags(teks).trim();
  return bersih ? bersih.split(/\s+/).length : 0;
}

function hitungKataOutline(outline) {
  return (outline.paragraf || []).reduce((acc, p) => acc + hitungKata(p), 0);
}

function hitungKataBab(bab) {
  return (bab.outlines || []).reduce((acc, out) => acc + hitungKataOutline(out), 0);
}

function tampilkanView(viewId) {
  ['view-rak', 'view-workspace'].forEach((id) => {
    $(id).classList.toggle('hidden', id !== viewId);
  });
  tutupAutocomplete();
  $('dropdown-opsi-buku')?.classList.add('hidden');
  if (viewId === 'view-workspace') {
    requestAnimationFrame(perbaruiPosisiSticky);
  }
}

function serializeEditor(el) {
  let out = '';
  el.childNodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue.replace(/\r?\n/g, '');
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const inner = serializeEditor(node);
      const isItalic =
        node.tagName === 'I' ||
        node.tagName === 'EM' ||
        node.style.fontStyle === 'italic';
      if (isItalic && inner) {
        out += `<i>${inner}</i>`;
      } else {
        out += inner;
      }
    }
  });
  return out;
}

function konversiBintangKeItalic(markup) {
  return markup.replace(/\*([^*\n]+?)\*/g, '<i>$1</i>');
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16)
  };
}

function cekWarnaTokoh(hex, listTokoh) {
  const target = hex.toLowerCase();
  const { r, g, b } = hexToRgb(target);
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  if (lum < 45) return { valid: false, pesan: 'Warna hitam atau terlalu gelap tidak diperbolehkan.' };
  if (lum > 225) return { valid: false, pesan: 'Warna putih atau terlalu terang tidak diperbolehkan.' };

  for (const t of listTokoh) {
    const w = t.warna.toLowerCase();
    if (w === target) return { valid: false, pesan: `Warna sudah dipakai tokoh "${t.nama}".` };
    const rgb2 = hexToRgb(w);
    if (Math.hypot(r - rgb2.r, g - rgb2.g, b - rgb2.b) < 26) {
      return { valid: false, pesan: `Warna terlalu mirip dengan tokoh "${t.nama}".` };
    }
  }
  return { valid: true, pesan: '' };
}

function warnaTersedia(listTokoh) {
  return PALET_TOKOH.find((hex) => cekWarnaTokoh(hex, listTokoh).valid) || '#38bdf8';
}

function setErrorTokoh(pesan = '') {
  const el = $('error-tokoh');
  if (!el) return;
  el.textContent = pesan;
  el.classList.toggle('hidden', !pesan);
}

function setErrorIstilah(pesan = '') {
  const el = $('error-istilah');
  if (!el) return;
  el.textContent = pesan;
  el.classList.toggle('hidden', !pesan);
}

function dapatkanEntitasTokoh(buku) {
  if (!buku || !Array.isArray(buku.tokoh)) return [];
  const items = [];
  buku.tokoh.forEach((t) => {
    items.push({ teks: t.nama, warna: t.warna, peran: 'Tokoh Utama' });
    (t.alias || []).forEach((a) => {
      items.push({ teks: a, warna: t.warna, peran: `Alias ${t.nama}` });
    });
  });
  return items.sort((a, b) => b.teks.length - a.teks.length);
}

function formatTeksKonsisten(markup, buku) {
  if (!markup) return '';
  const entitasTokoh = dapatkanEntitasTokoh(buku);
  const daftarIstilah = (buku?.istilah || []).slice().sort((a, b) => b.kata.length - a.kata.length);

  return markup
    .split(/(<\/?i>)/gi)
    .map((bagian) => {
      if (bagian.toLowerCase() === '<i>' || bagian.toLowerCase() === '</i>') return bagian;
      let teks = bagian;

      entitasTokoh.forEach((ent) => {
        const regex = new RegExp(`(^|[^a-zA-Z0-9_])(${escapeRegExp(ent.teks)})(?=$|[^a-zA-Z0-9_])`, 'gi');
        teks = teks.replace(regex, (_, sebelum) => `${sebelum}${ent.teks}`);
      });

      daftarIstilah.forEach((ist) => {
        const regex = new RegExp(`(^|[^a-zA-Z0-9_])(${escapeRegExp(ist.kata)})(?=$|[^a-zA-Z0-9_])`, 'gi');
        teks = teks.replace(regex, (_, sebelum) => `${sebelum}${ist.kata}`);
      });

      return teks;
    })
    .join('');
}

function renderSegmenBerwarna(teks, entitas) {
  if (!entitas.length || !teks) return escapeHTML(teks || '');

  const pola = entitas.map((e) => escapeRegExp(e.teks)).join('|');
  const regex = new RegExp(`(^|[^a-zA-Z0-9_])(${pola})(?=$|[^a-zA-Z0-9_])`, 'gi');

  let hasil = '';
  let lastIdx = 0;
  let match;

  while ((match = regex.exec(teks)) !== null) {
    const awalMatch = match.index + match[1].length;
    hasil += escapeHTML(teks.slice(lastIdx, awalMatch));

    const kataCocok = match[2];
    const info = entitas.find((e) => e.teks.toLowerCase() === kataCocok.toLowerCase());
    if (info) {
      hasil += `<span class="tokoh-highlight" style="color: ${info.warna};">${escapeHTML(info.teks)}</span>`;
    } else {
      hasil += escapeHTML(kataCocok);
    }
    lastIdx = awalMatch + kataCocok.length;
  }

  hasil += escapeHTML(teks.slice(lastIdx));
  return hasil;
}

function renderMarkupEditorHTML(markup, buku) {
  if (!markup) return '';
  const entitas = dapatkanEntitasTokoh(buku);
  return markup
    .split(/(<i>[\s\S]*?<\/i>)/gi)
    .map((part) => {
      if (/^<i>[\s\S]*<\/i>$/i.test(part)) {
        const isi = part.replace(/^<i>|<\/i>$/gi, '');
        return `<em>${renderSegmenBerwarna(isi, entitas)}</em>`;
      }
      return renderSegmenBerwarna(part, entitas);
    })
    .join('');
}

function renderMarkupFinalHTML(markup) {
  if (!markup) return '';
  return markup
    .split(/(<i>[\s\S]*?<\/i>)/gi)
    .map((part) => {
      if (/^<i>[\s\S]*<\/i>$/i.test(part)) {
        const isi = part.replace(/^<i>|<\/i>$/gi, '');
        return `<em>${escapeHTML(isi)}</em>`;
      }
      return escapeHTML(part);
    })
    .join('');
}

function getCaretOffset(el) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return 0;
  const range = sel.getRangeAt(0);
  const preRange = range.cloneRange();
  preRange.selectNodeContents(el);
  preRange.setEnd(range.endContainer, range.endOffset);
  return preRange.toString().length;
}

function setCaretOffset(el, offset) {
  el.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  let charCount = 0;
  let found = false;

  function traverse(node) {
    if (found) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const nextCount = charCount + node.length;
      if (offset <= nextCount) {
        range.setStart(node, Math.max(0, offset - charCount));
        range.collapse(true);
        found = true;
      }
      charCount = nextCount;
    } else {
      for (let i = 0; i < node.childNodes.length; i++) {
        traverse(node.childNodes[i]);
      }
    }
  }

  traverse(el);
  if (!found) {
    range.selectNodeContents(el);
    range.collapse(false);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

// ================= VIEW 1: RAK BUKU (GRID 3 KOLOM) =================
function renderRakBuku() {
  $('jumlah-buku').textContent = `${daftarBuku.length} Buku`;
  const rak = $('rak-buku');
  rak.innerHTML = '';
  $('empty-state').classList.toggle('hidden', daftarBuku.length > 0);

  daftarBuku.forEach((buku) => {
    const statusCls = buku.status === 'On-Going' ? 'status-ongoing' : buku.status === 'Tamat' ? 'status-tamat' : '';
    const coverStyle = buku.cover ? `background-image: url('${buku.cover}');` : `background-color: ${buku.warna};`;
    const coverText = buku.cover ? '' : `<span class="card-cover-title">${escapeHTML(buku.judul)}</span>`;

    const card = document.createElement('div');
    card.className = 'buku-card';
    card.innerHTML = `
      <div class="card-cover" style="${coverStyle}">
        <span class="status-badge ${statusCls}">${escapeHTML(buku.status)}</span>
        ${coverText}
      </div>
      <div class="card-body">
        <div class="card-title">${escapeHTML(buku.judul)}</div>
        <div class="card-meta">${buku.bab.length} Bab &bull; ${buku.tokoh.length} Tokoh</div>
        <div class="card-blurb">${buku.blurb ? escapeHTML(buku.blurb) : 'Belum ada sinopsis.'}</div>
      </div>
    `;
    card.addEventListener('click', () => bukaWorkspaceBuku(buku.id));
    rak.appendChild(card);
  });
}

// ================= VIEW 2: WORKSPACE BUKU & SISTEM 5 TAB =================
function bukaWorkspaceBuku(id, tabAwal = 'tokoh') {
  const buku = daftarBuku.find((b) => b.id === id);
  if (!buku) return;

  idBukuAktif = id;
  idBabAktif = buku.bab.length > 0 ? buku.bab[0].id : null;
  expandedTokohId = null;
  setErrorTokoh('');
  setErrorIstilah('');

  $('ws-judul-buku').textContent = buku.judul;
  const statusEl = $('ws-status-buku');
  statusEl.textContent = buku.status;
  statusEl.className = `status-badge ${buku.status === 'On-Going' ? 'status-ongoing' : buku.status === 'Tamat' ? 'status-tamat' : ''}`;

  warnaTokoh = warnaTersedia(buku.tokoh);
  $('input-warna-tokoh-custom').value = warnaTokoh;

  $('catatan-alur-editor').innerHTML = buku.catatanAlur || '';
  rapikanPenomoranAlur();

  renderPaletTokoh(buku);
  renderDaftarTokoh(buku);
  renderDaftarIstilah(buku);
  renderDaftarBabWorkspace();
  tampilkanView('view-workspace');
  aktifkanTabWorkspace(tabAwal);
}

function aktifkanTabWorkspace(namaTab) {
  tabWorkspaceAktif = namaTab;
  tutupAutocomplete();

  document.querySelectorAll('.ws-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === namaTab);
  });

  ['tokoh', 'istilah', 'alur', 'bab', 'pratinjau'].forEach((t) => {
    $(`tab-panel-${t}`).classList.toggle('hidden', t !== namaTab);
  });

  if (namaTab === 'bab') {
    if (idBabAktif && babAktif()) {
      bukaEditorBabWorkspace(idBabAktif);
    } else {
      tampilkanDaftarBabSubview();
    }
  } else if (namaTab === 'pratinjau') {
    bukaTabPratinjauBab();
  }

  requestAnimationFrame(perbaruiPosisiSticky);
}

// ================= TAB 1 & TAB 2: TOKOH & ISTILAH =================
function renderPaletTokoh(buku) {
  const grid = $('palet-warna-tokoh');
  grid.innerHTML = '';
  PALET_TOKOH.forEach((hex) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swatch-btn';
    btn.style.backgroundColor = hex;

    const cek = cekWarnaTokoh(hex, buku.tokoh);
    if (!cek.valid) {
      btn.classList.add('used');
      btn.title = cek.pesan;
    } else {
      if (warnaTokoh.toLowerCase() === hex.toLowerCase()) btn.classList.add('active');
      btn.addEventListener('click', () => {
        warnaTokoh = hex;
        $('input-warna-tokoh-custom').value = hex;
        setErrorTokoh('');
        renderPaletTokoh(buku);
      });
    }
    grid.appendChild(btn);
  });
}

function renderDaftarTokoh(buku) {
  $('jumlah-tokoh').textContent = `${buku.tokoh.length} Tokoh`;
  const list = $('daftar-tokoh');
  list.innerHTML = '';

  if (buku.tokoh.length === 0) {
    list.innerHTML = `<div class="tokoh-empty-msg">Belum ada tokoh terdaftar. Tambahkan tokoh utama di atas beserta warna khasnya.</div>`;
    return;
  }

  buku.tokoh.forEach((tokoh) => {
    const item = document.createElement('div');
    item.className = `tokoh-item ${expandedTokohId === tokoh.id ? 'open' : ''}`;
    item.innerHTML = `
      <div class="tokoh-header">
        <div class="tokoh-header-left">
          <span class="tokoh-dot" style="background-color: ${tokoh.warna};"></span>
          <span class="tokoh-name" style="color: ${tokoh.warna};">${escapeHTML(tokoh.nama)}</span>
        </div>
        <div class="tokoh-header-right">
          <span class="alias-count-badge">${tokoh.alias.length} Alias</span>
          <span>&#9662;</span>
          <button type="button" class="btn-delete-dark-red btn-del-tokoh" title="Hapus tokoh">&times;</button>
        </div>
      </div>
      <div class="tokoh-body">
        <div class="alias-list"></div>
        <form class="alias-add-form">
          <input type="text" aria-label="Alias tokoh" placeholder="Masukkan alias tokoh..." autocomplete="off" required>
          <button type="submit" class="btn-add-alias">+ Alias</button>
        </form>
      </div>
    `;

    item.querySelector('.tokoh-header').addEventListener('click', (e) => {
      if (e.target.closest('.btn-del-tokoh')) return;
      expandedTokohId = expandedTokohId === tokoh.id ? null : tokoh.id;
      renderDaftarTokoh(buku);
    });

    item.querySelector('.btn-del-tokoh').addEventListener('click', () => {
      buku.tokoh = buku.tokoh.filter((t) => t.id !== tokoh.id);
      if (expandedTokohId === tokoh.id) expandedTokohId = null;
      simpan();
      warnaTokoh = warnaTersedia(buku.tokoh);
      $('input-warna-tokoh-custom').value = warnaTokoh;
      renderPaletTokoh(buku);
      renderDaftarTokoh(buku);
    });

    const aliasBox = item.querySelector('.alias-list');
    if (tokoh.alias.length === 0) {
      aliasBox.innerHTML = `<span class="alias-empty">Belum ada alias untuk ${escapeHTML(tokoh.nama)}.</span>`;
    } else {
      tokoh.alias.forEach((alias, idx) => {
        const chip = document.createElement('span');
        chip.className = 'alias-chip';
        chip.style.color = tokoh.warna;
        chip.innerHTML = `${escapeHTML(alias)} <button type="button" class="btn-remove-alias">&times;</button>`;
        chip.querySelector('button').addEventListener('click', () => {
          tokoh.alias.splice(idx, 1);
          simpan();
          renderDaftarTokoh(buku);
        });
        aliasBox.appendChild(chip);
      });
    }

    item.querySelector('.alias-add-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = e.target.querySelector('input');
      const aliasBaru = formatKapital(inp.value);
      if (!aliasBaru) return;

      const duplikat = buku.tokoh.some(
        (t) => t.nama.toLowerCase() === aliasBaru.toLowerCase() || t.alias.some((a) => a.toLowerCase() === aliasBaru.toLowerCase())
      );
      if (duplikat) return setErrorTokoh(`Nama atau alias "${aliasBaru}" sudah terdaftar.`);

      setErrorTokoh('');
      tokoh.alias.push(aliasBaru);
      simpan();
      renderDaftarTokoh(buku);
    });

    list.appendChild(item);
  });
}

function renderDaftarIstilah(buku) {
  $('jumlah-istilah').textContent = `${buku.istilah.length} Istilah`;
  const grid = $('daftar-istilah');
  grid.innerHTML = '';

  if (buku.istilah.length === 0) {
    grid.innerHTML = `<div class="tokoh-empty-msg">Belum ada istilah atau efek bunyi yang ditambahkan.</div>`;
    return;
  }

  buku.istilah.forEach((ist, idx) => {
    const chip = document.createElement('div');
    chip.className = 'istilah-chip';
    chip.innerHTML = `
      <span class="istilah-chip-word">${escapeHTML(ist.kata)}</span>
      ${ist.keterangan ? `<span class="istilah-chip-ket">${escapeHTML(ist.keterangan)}</span>` : ''}
      <button type="button" class="btn-remove-alias" title="Hapus istilah">&times;</button>
    `;
    chip.querySelector('button').addEventListener('click', () => {
      buku.istilah.splice(idx, 1);
      simpan();
      renderDaftarIstilah(buku);
    });
    grid.appendChild(chip);
  });
}

// ================= TAB 3: CATATAN ALUR (TEKS BIASA RATA KIRI & PENOMORAN BERLANJUT) =================
const alurEditor = $('catatan-alur-editor');

function simpanCatatanAlurLangsung() {
  const buku = bukuAktif();
  if (!buku || !alurEditor) return;
  buku.catatanAlur = alurEditor.innerHTML;
  simpan();
  $('status-simpan-alur').textContent = 'Tersimpan';
}

// Menjaga nomor <ol> tetap berlanjut (1 -> 2 -> 3) meskipun diselingi <ul> atau sub-poin,
// dan baru mulai dari 1 lagi apabila dipisahkan paragraf teks biasa (<p>).
function rapikanPenomoranAlur() {
  if (!alurEditor) return;
  let nomorLanjut = 1;
  let adaOlSebelumnya = false;

  Array.from(alurEditor.children).forEach((child) => {
    if (child.tagName === 'OL') {
      if (adaOlSebelumnya && nomorLanjut > 1) {
        child.setAttribute('start', String(nomorLanjut));
      } else {
        child.removeAttribute('start');
      }
      const jumlahItem = child.querySelectorAll(':scope > li').length;
      nomorLanjut += jumlahItem;
      adaOlSebelumnya = true;
    } else if (child.tagName === 'UL') {
      // Tetap pertahankan penghitung nomor jika di tengahnya hanya ada bullet
    } else {
      if (child.textContent.trim().length > 0) {
        nomorLanjut = 1;
        adaOlSebelumnya = false;
      }
    }
  });
}

function fokusKeElemenAlur(el) {
  if (!el) return;
  alurEditor.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
}

function dapatkanBlokAktifAlur() {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  let node = sel.anchorNode;
  if (!node || !alurEditor.contains(node)) return null;

  if (node === alurEditor) {
    const child = alurEditor.childNodes[sel.anchorOffset] || alurEditor.lastChild;
    if (!child) return null;
    node = child;
  }

  if (node.nodeType === Node.TEXT_NODE) {
    if (node.parentNode === alurEditor) {
      const p = document.createElement('p');
      node.replaceWith(p);
      p.appendChild(node);
      return p;
    }
    node = node.parentNode;
  }

  while (node && node !== alurEditor) {
    if (node.tagName === 'LI' || node.tagName === 'P' || node.tagName === 'DIV') {
      return node;
    }
    node = node.parentNode;
  }
  return null;
}

// Mengangkat blok (LI, P, atau DIV) keluar melewati seluruh level UL/OL/LI
// sehingga selalu menjadi <p> langsung di bawah alurEditor (rata kiri penuh).
function liftToRootParagraph(blok) {
  if (!blok || !alurEditor || !alurEditor.contains(blok)) return null;

  let current = blok;

  if (current.tagName === 'LI') {
    const p = document.createElement('p');
    const subLists = [];
    Array.from(current.childNodes).forEach((child) => {
      if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')) {
        subLists.push(child);
      } else {
        p.appendChild(child);
      }
    });
    if (!p.innerHTML.trim()) p.innerHTML = '<br>';

    const parent = current.parentElement;
    parent.insertBefore(p, current);
    let titikSisip = p;
    subLists.forEach((sl) => {
      parent.insertBefore(sl, titikSisip.nextSibling);
      titikSisip = sl;
    });
    current.remove();
    current = p;
  } else if (current.tagName === 'DIV') {
    const p = document.createElement('p');
    p.innerHTML = current.innerHTML.trim() ? current.innerHTML : '<br>';
    current.replaceWith(p);
    current = p;
  }

  while (current.parentElement && current.parentElement !== alurEditor) {
    const parent = current.parentElement;
    const grandParent = parent.parentElement;
    if (!grandParent) break;

    const siblings = Array.from(parent.children);
    const idx = siblings.indexOf(current);
    const afterNodes = siblings.slice(idx + 1);

    if (afterNodes.length > 0) {
      const rightClone = parent.cloneNode(false);
      rightClone.removeAttribute('id');
      if (parent.tagName === 'LI') {
        rightClone.style.listStyle = 'none';
      }
      afterNodes.forEach((node) => rightClone.appendChild(node));
      grandParent.insertBefore(rightClone, parent.nextSibling);
    }

    grandParent.insertBefore(current, parent.nextSibling);

    if (parent.children.length === 0 && !parent.textContent.trim()) {
      parent.remove();
    }
  }

  current.style.marginLeft = '0px';
  current.style.paddingLeft = '0px';
  return current;
}

function gabungListBersebelahan(listEl) {
  if (!listEl || !listEl.parentElement) return listEl;
  const tag = listEl.tagName;

  const prev = listEl.previousElementSibling;
  if (prev && prev.tagName === tag) {
    while (listEl.firstChild) {
      prev.appendChild(listEl.firstChild);
    }
    listEl.remove();
    listEl = prev;
  }

  const next = listEl.nextElementSibling;
  if (next && next.tagName === tag) {
    while (next.firstChild) {
      listEl.appendChild(next.firstChild);
    }
    next.remove();
  }

  return listEl;
}

function jalankanAksiAlur(aksi) {
  if (!alurEditor) return;
  alurEditor.focus();
  const blok = dapatkanBlokAktifAlur();

  if (aksi === 'normal') {
    if (!blok) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      p.style.marginLeft = '0px';
      p.style.paddingLeft = '0px';
      alurEditor.appendChild(p);
      fokusKeElemenAlur(p);
    } else {
      const rootP = liftToRootParagraph(blok);
      fokusKeElemenAlur(rootP);
    }
  } else if (aksi === 'ol' || aksi === 'ul') {
    const targetTag = aksi.toUpperCase();

    if (!blok) {
      const list = document.createElement(targetTag);
      const li = document.createElement('li');
      li.innerHTML = '<br>';
      list.appendChild(li);
      alurEditor.appendChild(list);
      gabungListBersebelahan(list);
      fokusKeElemenAlur(li);
    } else if (blok.tagName === 'P' || blok.tagName === 'DIV') {
      const rootP = liftToRootParagraph(blok);
      const list = document.createElement(targetTag);
      const li = document.createElement('li');
      li.innerHTML = rootP.innerHTML.trim() ? rootP.innerHTML : '<br>';
      list.appendChild(li);
      rootP.replaceWith(list);
      gabungListBersebelahan(list);
      fokusKeElemenAlur(li);
    } else if (blok.tagName === 'LI') {
      const parentList = blok.parentElement;
      if (parentList.tagName === targetTag) {
        const rootP = liftToRootParagraph(blok);
        fokusKeElemenAlur(rootP);
      } else {
        const semuaLi = Array.from(parentList.children);
        const idx = semuaLi.indexOf(blok);
        const setelah = semuaLi.slice(idx + 1);

        const listBaru = document.createElement(targetTag);
        listBaru.appendChild(blok);
        parentList.parentElement.insertBefore(listBaru, parentList.nextSibling);

        if (setelah.length > 0) {
          const listSisa = document.createElement(parentList.tagName);
          setelah.forEach((item) => listSisa.appendChild(item));
          listBaru.parentElement.insertBefore(listSisa, listBaru.nextSibling);
        }

        if (parentList.children.length === 0) parentList.remove();
        gabungListBersebelahan(listBaru);
        fokusKeElemenAlur(blok);
      }
    }
  } else if (aksi === 'indent') {
    if (!blok) return;
    if (blok.tagName === 'LI') {
      const prevLi = blok.previousElementSibling;
      if (prevLi && prevLi.tagName === 'LI') {
        let subList = Array.from(prevLi.children).find((el) => el.tagName === 'UL' || el.tagName === 'OL');
        if (!subList) {
          subList = document.createElement('ul');
          prevLi.appendChild(subList);
        }
        subList.appendChild(blok);
        fokusKeElemenAlur(blok);
      }
    } else if (blok.tagName === 'P' || blok.tagName === 'DIV') {
      const saatIni = parseInt(blok.style.marginLeft || '0', 10);
      blok.style.marginLeft = `${saatIni + 24}px`;
      fokusKeElemenAlur(blok);
    }
  } else if (aksi === 'outdent') {
    if (!blok) return;
    if (blok.tagName === 'LI') {
      const parentList = blok.parentElement;
      const grandParentLi = parentList.parentElement;
      if (grandParentLi && grandParentLi.tagName === 'LI') {
        const outerList = grandParentLi.parentElement;
        outerList.insertBefore(blok, grandParentLi.nextSibling);
        if (parentList.children.length === 0) parentList.remove();
        fokusKeElemenAlur(blok);
      } else {
        const rootP = liftToRootParagraph(blok);
        fokusKeElemenAlur(rootP);
      }
    } else if (blok.tagName === 'P' || blok.tagName === 'DIV') {
      const saatIni = parseInt(blok.style.marginLeft || '0', 10);
      if (saatIni > 0) {
        blok.style.marginLeft = `${Math.max(0, saatIni - 24)}px`;
        fokusKeElemenAlur(blok);
      } else {
        const rootP = liftToRootParagraph(blok);
        fokusKeElemenAlur(rootP);
      }
    }
  }

  rapikanPenomoranAlur();
  simpanCatatanAlurLangsung();
}

alurEditor?.addEventListener('input', () => {
  const buku = bukuAktif();
  if (!buku) return;
  rapikanPenomoranAlur();
  $('status-simpan-alur').textContent = 'Menyimpan...';
  clearTimeout(alurSaveTimer);
  alurSaveTimer = setTimeout(() => {
    simpanCatatanAlurLangsung();
  }, 400);
});

alurEditor?.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    jalankanAksiAlur(e.shiftKey ? 'outdent' : 'indent');
  }
});

document.querySelectorAll('[data-alur-action]').forEach((btn) => {
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => jalankanAksiAlur(btn.dataset.alurAction));
});

document.querySelectorAll('[data-alur-cmd]').forEach((btn) => {
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    if (!alurEditor) return;
    alurEditor.focus();
    document.execCommand(btn.dataset.alurCmd, false, null);
    simpanCatatanAlurLangsung();
  });
});

// ================= TAB 4: BAB (DAFTAR BAB, MODE NORMAL/ADVANCE, DRAG & DELETE) =================
function tampilkanDaftarBabSubview() {
  $('bab-list-subview').classList.remove('hidden');
  $('bab-editor-subview').classList.add('hidden');
  renderDaftarBabWorkspace();
  requestAnimationFrame(perbaruiPosisiSticky);
}

function renderDaftarBabWorkspace() {
  const buku = bukuAktif();
  if (!buku) return;

  $('bab-total-info').textContent = `${buku.bab.length} Bab Tersimpan`;
  const list = $('daftar-bab');
  list.innerHTML = '';
  $('bab-empty-state').classList.toggle('hidden', buku.bab.length > 0);

  buku.bab.forEach((bab, idx) => {
    const totalKata = hitungKataBab(bab);
    const statusCls = bab.status === 'Selesai' ? 'status-tamat' : 'status-ongoing';
    const modeLabel = bab.mode === 'normal' ? 'Normal' : `${bab.outlines.length} Outline`;

    const card = document.createElement('div');
    card.className = 'bab-card';
    card.innerHTML = `
      <div class="bab-card-info">
        <div class="bab-card-title">${escapeHTML(bab.judul)}</div>
        <div class="bab-card-meta">${modeLabel} &bull; ${totalKata.toLocaleString('id-ID')} / ${Number(bab.targetKata).toLocaleString('id-ID')} Kata</div>
      </div>
      <div class="bab-card-right">
        <span class="status-badge ${statusCls}">${bab.status}</span>
        <button type="button" class="btn-delete-dark-red btn-del-bab" title="Hapus bab">&times;</button>
      </div>
    `;

    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn-del-bab')) return;
      bukaEditorBabWorkspace(bab.id);
    });

    card.querySelector('.btn-del-bab').addEventListener('click', () => {
      undoSnapshot = JSON.parse(JSON.stringify(buku.bab));
      buku.bab.splice(idx, 1);
      if (idBabAktif === bab.id) idBabAktif = buku.bab[0]?.id || null;
      simpan();
      renderDaftarBabWorkspace();
      tampilkanToastWorkspace(`Bab "${bab.judul}" dihapus.`, true);
    });

    list.appendChild(card);
  });
}

function perbaruiProgresBab() {
  const bab = babAktif();
  if (!bab) return;

  const total = hitungKataBab(bab);
  const target = Number(bab.targetKata) || 1000;
  const tercapai = total >= target;

  const pill = $('editor-progress-pill');
  pill.textContent = `${total.toLocaleString('id-ID')} / ${target.toLocaleString('id-ID')} Kata`;
  pill.classList.toggle('tercapai', tercapai);

  $('btn-terapkan-bab').disabled = !tercapai;
}

function bukaEditorBabWorkspace(babId) {
  const buku = bukuAktif();
  if (!buku) return;
  const bab = buku.bab.find((b) => b.id === babId);
  if (!bab) return tampilkanDaftarBabSubview();

  idBabAktif = bab.id;
  $('bab-list-subview').classList.add('hidden');
  $('bab-editor-subview').classList.remove('hidden');
  $('editor-judul-bab').textContent = bab.judul;

  perbaruiProgresBab();
  terapkanTampilanModeBab();
  requestAnimationFrame(perbaruiPosisiSticky);
}

function terapkanTampilanModeBab() {
  const bab = babAktif();
  if (!bab) return;

  const isNormal = bab.mode === 'normal';
  $('btn-mode-normal').classList.toggle('active', isNormal);
  $('btn-mode-advance').classList.toggle('active', !isNormal);
  $('area-mode-normal').classList.toggle('hidden', !isNormal);
  $('area-mode-advance').classList.toggle('hidden', isNormal);
  $('form-tambah-outline').classList.toggle('hidden', isNormal);

  if (isNormal) {
    if (!bab.outlines.length) {
      bab.outlines.push({
        id: Date.now().toString(),
        judul: 'Isi Cerita',
        expanded: true,
        paragraf: ['']
      });
      simpan();
    }
    renderEditorModeNormal();
  } else {
    renderDaftarOutline();
  }
}

function ubahModeBab(modeBaru) {
  const bab = babAktif();
  if (!bab || bab.mode === modeBaru) return;

  if (modeBaru === 'normal') {
    const gabungan = [];
    bab.outlines.forEach((out) => {
      (out.paragraf || []).forEach((p) => gabungan.push(p));
    });
    bab.outlines = [
      {
        id: bab.outlines[0]?.id || Date.now().toString(),
        judul: bab.outlines[0]?.judul || 'Bagian 1',
        expanded: true,
        paragraf: gabungan.length ? gabungan : ['']
      }
    ];
  } else {
    bab.outlines.forEach((out) => {
      out.expanded = true;
    });
  }

  bab.mode = modeBaru;
  simpan();
  terapkanTampilanModeBab();
}

function pasangDragHandle(handleEl, itemEl, containerEl, onReorder) {
  handleEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();

    const items = Array.from(containerEl.children);
    const fromIdx = items.indexOf(itemEl);
    if (fromIdx === -1) return;

    let toIdx = fromIdx;
    itemEl.classList.add('is-dragging');
    handleEl.setPointerCapture(e.pointerId);

    const onMove = (ev) => {
      items.forEach((el) => el.classList.remove('drop-target-above', 'drop-target-below'));
      const clientY = ev.clientY;
      let targetIdx = fromIdx;

      for (let i = 0; i < items.length; i++) {
        const rect = items[i].getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (clientY < midY) {
          targetIdx = i;
          break;
        }
        targetIdx = i;
      }

      toIdx = targetIdx;
      if (toIdx !== fromIdx && items[toIdx]) {
        items[toIdx].classList.add(toIdx < fromIdx ? 'drop-target-above' : 'drop-target-below');
      }
    };

    const onUp = () => {
      handleEl.removeEventListener('pointermove', onMove);
      handleEl.removeEventListener('pointerup', onUp);
      handleEl.removeEventListener('pointercancel', onUp);
      items.forEach((el) => el.classList.remove('is-dragging', 'drop-target-above', 'drop-target-below'));

      if (toIdx !== fromIdx) {
        onReorder(fromIdx, toIdx);
      }
    };

    handleEl.addEventListener('pointermove', onMove);
    handleEl.addEventListener('pointerup', onUp);
    handleEl.addEventListener('pointercancel', onUp);
  });
}

function buatElemenParagrafEditor(buku, bab, outIdx, pIdx, markupParagraf, pListEl, onRefresh) {
  const outline = bab.outlines[outIdx];
  const pItem = document.createElement('div');
  pItem.className = 'paragraf-item';
  pItem.dataset.outIdx = outIdx;
  pItem.dataset.pIdx = pIdx;

  pItem.innerHTML = `
    <button type="button" class="drag-handle" title="Tahan & geser urutan paragraf">${DRAG_ICON_SVG}</button>
    <div class="paragraf-editor" data-out-idx="${outIdx}" data-p-idx="${pIdx}" contenteditable="true" data-placeholder="Tulis paragraf di sini..."></div>
    <button type="button" class="btn-delete-dark-red btn-del-paragraf" title="Hapus seluruh paragraf">&times;</button>
  `;

  const handleEl = pItem.querySelector('.drag-handle');
  pasangDragHandle(handleEl, pItem, pListEl, (fromIdx, toIdx) => {
    const [moved] = outline.paragraf.splice(fromIdx, 1);
    outline.paragraf.splice(toIdx, 0, moved);
    simpan();
    onRefresh();
  });

  pItem.querySelector('.btn-del-paragraf').addEventListener('click', () => {
    undoSnapshot = JSON.parse(JSON.stringify(bab.outlines));
    if (outline.paragraf.length > 1) {
      outline.paragraf.splice(pIdx, 1);
    } else {
      outline.paragraf[0] = '';
    }
    simpan();
    perbaruiProgresBab();
    onRefresh();
    tampilkanToastWorkspace('Paragraf dihapus.', true);
  });

  const editorEl = pItem.querySelector('.paragraf-editor');
  const diformatAwal = formatTeksKonsisten(markupParagraf, buku);
  outline.paragraf[pIdx] = diformatAwal;
  editorEl.innerHTML = renderMarkupEditorHTML(diformatAwal, buku);

  editorEl.addEventListener('focus', () => {
    lastActiveEditor = { el: editorEl, outIdx, pIdx };
  });

  editorEl.addEventListener('input', (e) => {
    lastActiveEditor = { el: editorEl, outIdx, pIdx };
    let markup = serializeEditor(editorEl);
    outline.paragraf[pIdx] = markup;

    const butuhRenderUlang =
      e.inputType === 'insertText' && e.data && /[\s.,!?;:"'()—\-*]/.test(e.data);

    if (butuhRenderUlang) {
      const offset = getCaretOffset(editorEl);
      const denganItalic = konversiBintangKeItalic(markup);
      const diformat = formatTeksKonsisten(denganItalic, buku);
      if (diformat !== markup) {
        outline.paragraf[pIdx] = diformat;
        editorEl.innerHTML = renderMarkupEditorHTML(diformat, buku);
        const koreksiOffset = denganItalic !== markup ? Math.max(0, offset - 2) : offset;
        setCaretOffset(editorEl, koreksiOffset);
      }
    }

    simpan();
    const badgeOut = $(`out-words-${outIdx}`);
    if (badgeOut) badgeOut.textContent = `${hitungKataOutline(outline)} kata`;
    perbaruiProgresBab();
    periksaAutocomplete(editorEl, outIdx, pIdx);
  });

  editorEl.addEventListener('blur', () => {
    setTimeout(() => {
      const markup = serializeEditor(editorEl);
      const diformat = formatTeksKonsisten(konversiBintangKeItalic(markup), buku);
      outline.paragraf[pIdx] = diformat;
      editorEl.innerHTML = renderMarkupEditorHTML(diformat, buku);
      simpan();
      tutupAutocomplete();
    }, 170);
  });

  editorEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
      e.preventDefault();
      toggleItalicAktif();
      return;
    }

    if (!$('autocomplete-popup').classList.contains('hidden')) {
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        terapkanPilihanAutocomplete(acIndex);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        acIndex = (acIndex + 1) % acMatches.length;
        renderPopupAutocomplete();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        acIndex = (acIndex - 1 + acMatches.length) % acMatches.length;
        renderPopupAutocomplete();
        return;
      }
      if (e.key === 'Escape') {
        tutupAutocomplete();
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const teksPolos = editorEl.innerText.replace(/\r?\n/g, '');
      const pos = getCaretOffset(editorEl);
      const markupSekarang = serializeEditor(editorEl);

      if (pos >= teksPolos.length) {
        outline.paragraf[pIdx] = formatTeksKonsisten(markupSekarang, buku);
        outline.paragraf.splice(pIdx + 1, 0, '');
      } else {
        const sebelum = formatTeksKonsisten(teksPolos.slice(0, pos).trimEnd(), buku);
        const sesudah = teksPolos.slice(pos).trimStart();
        outline.paragraf[pIdx] = sebelum;
        outline.paragraf.splice(pIdx + 1, 0, sesudah);
      }

      simpan();
      perbaruiProgresBab();
      onRefresh();

      const nextEditor = document.querySelector(`.paragraf-editor[data-out-idx="${outIdx}"][data-p-idx="${pIdx + 1}"]`);
      if (nextEditor) setCaretOffset(nextEditor, 0);
      return;
    }

    if (e.key === 'Backspace' && pIdx > 0 && getCaretOffset(editorEl) === 0) {
      e.preventDefault();
      const markupAtas = outline.paragraf[pIdx - 1];
      const teksPolosAtas = stripItalicTags(markupAtas);
      const markupBawah = serializeEditor(editorEl);
      const pemisah = teksPolosAtas && markupBawah && !teksPolosAtas.endsWith(' ') ? ' ' : '';
      const posisiGabung = teksPolosAtas.length + pemisah.length;

      outline.paragraf[pIdx - 1] = markupAtas + pemisah + markupBawah;
      outline.paragraf.splice(pIdx, 1);
      simpan();
      perbaruiProgresBab();
      onRefresh();

      const prevEditor = document.querySelector(`.paragraf-editor[data-out-idx="${outIdx}"][data-p-idx="${pIdx - 1}"]`);
      if (prevEditor) setCaretOffset(prevEditor, posisiGabung);
    }
  });

  return pItem;
}

function renderEditorModeNormal() {
  const buku = bukuAktif();
  const bab = babAktif();
  if (!buku || !bab) return;

  const listEl = $('daftar-paragraf-normal');
  listEl.innerHTML = '';
  const outline = bab.outlines[0];

  outline.paragraf.forEach((markupParagraf, pIdx) => {
    const pItem = buatElemenParagrafEditor(buku, bab, 0, pIdx, markupParagraf, listEl, renderEditorModeNormal);
    listEl.appendChild(pItem);
  });
}

function renderDaftarOutline() {
  const buku = bukuAktif();
  const bab = babAktif();
  if (!buku || !bab) return;

  const container = $('daftar-outline');
  container.innerHTML = '';
  $('outline-empty-state').classList.toggle('hidden', bab.outlines.length > 0);

  bab.outlines.forEach((outline, outIdx) => {
    if (!Array.isArray(outline.paragraf) || outline.paragraf.length === 0) {
      outline.paragraf = [''];
    }

    const card = document.createElement('div');
    card.className = `outline-card ${outline.expanded !== false ? 'open' : ''}`;
    card.dataset.outIdx = outIdx;
    const kataOutline = hitungKataOutline(outline);

    card.innerHTML = `
      <div class="outline-header">
        <div class="outline-header-left">
          <button type="button" class="drag-handle btn-drag-outline" title="Tahan & geser urutan outline">${DRAG_ICON_SVG}</button>
          <span class="outline-num">#${outIdx + 1}</span>
          <input type="text" class="outline-title-input" aria-label="Judul poin outline" value="${escapeHTML(outline.judul)}" placeholder="Masukkan judul poin outline...">
        </div>
        <div class="outline-header-right">
          <span class="outline-word-badge" id="out-words-${outIdx}">${kataOutline} kata</span>
          <button type="button" class="btn-toggle-outline" title="Buka/Tutup">&#9662;</button>
          <button type="button" class="btn-delete-dark-red btn-del-out" title="Hapus outline">&times;</button>
        </div>
      </div>
      <div class="outline-body">
        <div class="paragraf-list"></div>
        <button type="button" class="btn-add-paragraf">+ Paragraf Baru</button>
      </div>
    `;

    const dragOutHandle = card.querySelector('.btn-drag-outline');
    pasangDragHandle(dragOutHandle, card, container, (fromIdx, toIdx) => {
      const [moved] = bab.outlines.splice(fromIdx, 1);
      bab.outlines.splice(toIdx, 0, moved);
      simpan();
      renderDaftarOutline();
    });

    card.querySelector('.outline-title-input').addEventListener('input', (e) => {
      outline.judul = e.target.value;
      simpan();
    });

    card.querySelector('.btn-toggle-outline').addEventListener('click', () => {
      outline.expanded = outline.expanded === false;
      card.classList.toggle('open', outline.expanded);
      simpan();
    });

    card.querySelector('.btn-del-out').addEventListener('click', () => {
      undoSnapshot = JSON.parse(JSON.stringify(bab.outlines));
      bab.outlines.splice(outIdx, 1);
      simpan();
      perbaruiProgresBab();
      renderDaftarOutline();
      tampilkanToastWorkspace(`Outline "${outline.judul}" dihapus.`, true);
    });

    const pListEl = card.querySelector('.paragraf-list');
    outline.paragraf.forEach((markupParagraf, pIdx) => {
      const pItem = buatElemenParagrafEditor(buku, bab, outIdx, pIdx, markupParagraf, pListEl, renderDaftarOutline);
      pListEl.appendChild(pItem);
    });

    card.querySelector('.btn-add-paragraf').addEventListener('click', () => {
      outline.paragraf.push('');
      simpan();
      renderDaftarOutline();
      const semuaEditor = document.querySelectorAll(`.paragraf-editor[data-out-idx="${outIdx}"]`);
      if (semuaEditor.length > 0) semuaEditor[semuaEditor.length - 1].focus();
    });

    container.appendChild(card);
  });
}

function toggleItalicAktif() {
  if (!lastActiveEditor || !document.body.contains(lastActiveEditor.el)) return;
  const bab = babAktif();
  const { el, outIdx, pIdx } = lastActiveEditor;

  el.focus();
  document.execCommand('italic', false, null);

  const markup = serializeEditor(el);
  if (bab && bab.outlines[outIdx]) {
    bab.outlines[outIdx].paragraf[pIdx] = markup;
    simpan();
  }
}

function sisipPemicuIstilah() {
  if (!lastActiveEditor || !document.body.contains(lastActiveEditor.el)) return;
  const { el, outIdx, pIdx } = lastActiveEditor;
  el.focus();
  document.execCommand('insertText', false, '/');
  periksaAutocomplete(el, outIdx, pIdx);
}

['btn-format-italic', 'btn-sisip-istilah'].forEach((btnId) => {
  $(btnId)?.addEventListener('mousedown', (e) => e.preventDefault());
});

// ================= AUTOCOMPLETE TOKOH & ISTILAH =================
function periksaAutocomplete(editorEl, outIdx, pIdx) {
  const buku = bukuAktif();
  if (!buku) return tutupAutocomplete();

  const teks = editorEl.innerText.replace(/\r?\n/g, '');
  const pos = getCaretOffset(editorEl);
  const teksSebelum = teks.slice(0, pos);

  const matchIstilah = teksSebelum.match(/(?:^|\s)(\/[a-zA-Z0-9_-]*)$/);
  if (matchIstilah) {
    const daftarIstilah = buku.istilah || [];
    if (!daftarIstilah.length) return tutupAutocomplete();

    const fullTrigger = matchIstilah[1];
    const query = fullTrigger.slice(1).toLowerCase();

    const cocokIstilah = daftarIstilah
      .filter(
        (ist) =>
          !query ||
          ist.kata.toLowerCase().includes(query) ||
          (ist.keterangan && ist.keterangan.toLowerCase().includes(query))
      )
      .map((ist) => ({
        tipe: 'istilah',
        teks: ist.kata,
        peran: ist.keterangan || 'Istilah'
      }));

    if (cocokIstilah.length === 0) return tutupAutocomplete();

    acMatches = cocokIstilah;
    acIndex = 0;
    acTargetInfo = { el: editorEl, outIdx, pIdx, prefixLen: fullTrigger.length, mode: 'istilah' };
    renderPopupAutocomplete();
    return;
  }

  const entitas = dapatkanEntitasTokoh(buku);
  if (!entitas.length) return tutupAutocomplete();

  const matchKata = teksSebelum.match(/(?:^|[^a-zA-Z0-9_/])([a-zA-Z0-9_]+(?:\s[a-zA-Z0-9_]+)?)$/);
  if (!matchKata) return tutupAutocomplete();

  const frasaKetik = matchKata[1];
  const frasaLower = frasaKetik.toLowerCase();

  let cocok = entitas.filter(
    (e) => e.teks.toLowerCase().startsWith(frasaLower) && e.teks.toLowerCase() !== frasaLower
  );

  let panjangPrefix = frasaKetik.length;
  if (cocok.length === 0 && frasaKetik.includes(' ')) {
    const kataTerakhir = frasaKetik.split(' ').pop();
    const kataLower = kataTerakhir.toLowerCase();
    cocok = entitas.filter(
      (e) => e.teks.toLowerCase().startsWith(kataLower) && e.teks.toLowerCase() !== kataLower
    );
    panjangPrefix = kataTerakhir.length;
  }

  if (cocok.length === 0) return tutupAutocomplete();

  acMatches = cocok.map((c) => ({ tipe: 'tokoh', ...c }));
  acIndex = 0;
  acTargetInfo = { el: editorEl, outIdx, pIdx, prefixLen: panjangPrefix, mode: 'tokoh' };
  renderPopupAutocomplete();
}

function renderPopupAutocomplete() {
  const popup = $('autocomplete-popup');
  if (!acTargetInfo || acMatches.length === 0) return tutupAutocomplete();

  const rect = acTargetInfo.el.getBoundingClientRect();
  popup.style.left = `${Math.min(rect.left, window.innerWidth - 260)}px`;
  popup.style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 210)}px`;

  const judulHint =
    acTargetInfo.mode === 'istilah'
      ? 'Daftar Istilah &bull; Tekan <strong>Tab</strong> / tap'
      : 'Tokoh &amp; Alias &bull; Tekan <strong>Tab</strong> / tap';

  popup.innerHTML = `<div class="autocomplete-hint">${judulHint}</div>`;

  acMatches.forEach((item, idx) => {
    const row = document.createElement('div');
    row.className = `autocomplete-item ${idx === acIndex ? 'selected' : ''}`;

    if (item.tipe === 'istilah') {
      row.innerHTML = `
        <div class="autocomplete-item-left">
          <span style="color: #fbbf24;">/ ${escapeHTML(item.teks)}</span>
        </div>
        <span class="autocomplete-role">${escapeHTML(item.peran)}</span>
      `;
    } else {
      row.innerHTML = `
        <div class="autocomplete-item-left">
          <span class="tokoh-dot" style="background-color: ${item.warna};"></span>
          <span style="color: ${item.warna};">${escapeHTML(item.teks)}</span>
        </div>
        <span class="autocomplete-role">${escapeHTML(item.peran)}</span>
      `;
    }

    row.addEventListener('mousedown', (e) => {
      e.preventDefault();
      terapkanPilihanAutocomplete(idx);
    });
    popup.appendChild(row);
  });

  popup.classList.remove('hidden');
}

function terapkanPilihanAutocomplete(idx) {
  if (!acTargetInfo || !acMatches[idx]) return;
  const buku = bukuAktif();
  const bab = babAktif();
  const { el, outIdx, pIdx, prefixLen } = acTargetInfo;
  const pilihan = acMatches[idx].teks;

  el.focus();
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    for (let i = 0; i < prefixLen; i++) {
      sel.modify('extend', 'backward', 'character');
    }
    document.execCommand('insertText', false, pilihan + ' ');
  }

  const offset = getCaretOffset(el);
  const markup = serializeEditor(el);
  const diformat = formatTeksKonsisten(markup, buku);
  bab.outlines[outIdx].paragraf[pIdx] = diformat;
  el.innerHTML = renderMarkupEditorHTML(diformat, buku);
  setCaretOffset(el, offset);

  simpan();
  const badgeOut = $(`out-words-${outIdx}`);
  if (badgeOut) badgeOut.textContent = `${hitungKataOutline(bab.outlines[outIdx])} kata`;
  perbaruiProgresBab();
  tutupAutocomplete();
}

function tutupAutocomplete() {
  $('autocomplete-popup')?.classList.add('hidden');
  acMatches = [];
  acIndex = 0;
  acTargetInfo = null;
}

// ================= TAB 5: PRATINJAU BAB & LOMPAT KE EDITOR =================
function bukaTabPratinjauBab() {
  const buku = bukuAktif();
  if (!buku) return;

  const selBab = $('select-bab-pratinjau');
  selBab.innerHTML = '';

  if (buku.bab.length === 0) {
    $('preview-paper').innerHTML = `<p style="text-indent: 0; color: #71717a; text-align: center;">Belum ada bab yang ditulis pada buku ini.</p>`;
    $('preview-word-summary').textContent = 'Total: 0 Kata';
    return;
  }

  buku.bab.forEach((b) => {
    const opt = document.createElement('option');
    opt.value = b.id;
    opt.textContent = b.judul;
    selBab.appendChild(opt);
  });

  if (!idBabAktif || !buku.bab.some((b) => b.id === idBabAktif)) {
    idBabAktif = buku.bab[0].id;
  }
  selBab.value = idBabAktif;
  muatFilterOutlinePratinjau();
  renderKontenPreview('ALL');
}

function muatFilterOutlinePratinjau() {
  const bab = babAktif();
  const select = $('select-filter-preview');
  select.innerHTML = `<option value="ALL">Semua Outline</option>`;
  if (!bab) return;

  select.classList.toggle('hidden', bab.mode === 'normal');
  bab.outlines.forEach((out, idx) => {
    const opt = document.createElement('option');
    opt.value = idx.toString();
    opt.textContent = `#${idx + 1}: ${out.judul}`;
    select.appendChild(opt);
  });
}

function renderKontenPreview(filterVal) {
  const buku = bukuAktif();
  const bab = babAktif();
  const paper = $('preview-paper');
  paper.innerHTML = '';
  if (!buku || !bab) return;

  const indeksOutline =
    filterVal === 'ALL'
      ? bab.outlines.map((_, idx) => idx)
      : [parseInt(filterVal, 10)].filter((n) => !Number.isNaN(n) && bab.outlines[n]);

  const daftarTampil = [];
  indeksOutline.forEach((outIdx) => {
    const out = bab.outlines[outIdx];
    (out.paragraf || []).forEach((p, pIdx) => {
      const bersih = p.trim();
      if (bersih) {
        daftarTampil.push({
          outIdx,
          pIdx,
          markup: formatTeksKonsisten(bersih, buku)
        });
      }
    });
  });

  const totalKataPreview = daftarTampil.reduce((acc, item) => acc + hitungKata(item.markup), 0);
  $('preview-word-summary').textContent = `${daftarTampil.length} Paragraf (${totalKataPreview.toLocaleString('id-ID')} Kata)`;

  if (daftarTampil.length === 0) {
    paper.innerHTML = `<p style="text-indent: 0; color: #71717a; text-align: center;">Belum ada isi cerita pada bab ini.</p>`;
    return;
  }

  daftarTampil.forEach((item) => {
    const pEl = document.createElement('p');
    pEl.title = 'Klik 2x untuk mengedit paragraf ini';
    pEl.innerHTML = renderMarkupEditorHTML(item.markup, buku);

    let lastTap = 0;
    pEl.addEventListener('dblclick', () => lompatEditParagraf(item.outIdx, item.pIdx));
    pEl.addEventListener('touchend', () => {
      const now = Date.now();
      if (now - lastTap < 320) {
        lompatEditParagraf(item.outIdx, item.pIdx);
      }
      lastTap = now;
    });

    paper.appendChild(pEl);
  });
}

function lompatEditParagraf(outIdx, pIdx) {
  const bab = babAktif();
  if (!bab) return;

  if (bab.mode !== 'normal' && bab.outlines[outIdx]) {
    bab.outlines[outIdx].expanded = true;
  }

  aktifkanTabWorkspace('bab');
  bukaEditorBabWorkspace(bab.id);

  requestAnimationFrame(() => {
    const targetEditor = document.querySelector(`.paragraf-editor[data-out-idx="${outIdx}"][data-p-idx="${pIdx}"]`);
    if (!targetEditor) return;

    const cardItem = targetEditor.closest('.paragraf-item');
    if (cardItem) {
      cardItem.classList.remove('flash-highlight');
      void cardItem.offsetWidth;
      cardItem.classList.add('flash-highlight');
    }

    targetEditor.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setCaretOffset(targetEditor, targetEditor.innerText.length);
  });
}

function dapatkanTeksFinalBab(buku, bab) {
  const semuaParagraf = [];
  bab.outlines.forEach((out) => {
    (out.paragraf || []).forEach((p) => {
      const bersih = formatTeksKonsisten(p.trim(), buku);
      if (bersih) semuaParagraf.push(bersih);
    });
  });
  return semuaParagraf.join('\n\n');
}

function terapkanStatusSelesaiBab() {
  const buku = bukuAktif();
  const bab = babAktif();
  if (!buku || !bab) return;

  if (hitungKataBab(bab) < bab.targetKata) return;

  bab.teksFinal = dapatkanTeksFinalBab(buku, bab);
  bab.status = 'Selesai';
  simpan();
  aktifkanTabWorkspace('pratinjau');
  tampilkanToastWorkspace(`Bab "${bab.judul}" ditandai selesai & siap disalin!`);
}

// ================= FORM MODAL BUKU & BAB =================
function bukaFormBuku(editMode = false) {
  modeEditBuku = editMode;
  $('form-buku-baru').reset();

  if (editMode && bukuAktif()) {
    const buku = bukuAktif();
    $('modal-buku-judul').textContent = 'Edit Informasi Buku';
    $('btn-submit-buku').textContent = 'Simpan Perubahan';
    $('input-judul').value = buku.judul;
    $('input-status').value = buku.status;
    $('input-target').value = buku.targetKata;
    $('input-blurb').value = buku.blurb || '';

    warnaSampul = buku.warna || '#1e3a5f';
    document.querySelectorAll('.warna-opsi').forEach((b) => {
      b.classList.toggle('active', b.dataset.color === warnaSampul);
    });

    coverBase64 = buku.cover || '';
    if (coverBase64) {
      $('preview-cover-img').src = coverBase64;
      $('preview-cover-box').classList.remove('hidden');
    } else {
      $('preview-cover-box').classList.add('hidden');
    }
  } else {
    $('modal-buku-judul').textContent = 'Buat Buku Baru';
    $('btn-submit-buku').textContent = 'Simpan Buku';
    coverBase64 = '';
    $('preview-cover-box').classList.add('hidden');
    warnaSampul = '#1e3a5f';
    document.querySelectorAll('.warna-opsi').forEach((b, i) => b.classList.toggle('active', i === 0));
  }

  $('modal-buat-buku').classList.remove('hidden');
  $('input-judul').focus();
}

function bukaFormBab(editMode = false) {
  const buku = bukuAktif();
  if (!buku) return;
  modeEditBab = editMode;

  if (editMode && babAktif()) {
    const bab = babAktif();
    $('modal-bab-judul').textContent = 'Edit Judul & Target Bab';
    $('btn-submit-bab').textContent = 'Simpan Perubahan';
    $('input-judul-bab').value = bab.judul;
    $('input-target-bab').value = bab.targetKata;
    $('input-mode-bab-awal').value = bab.mode || 'advance';
  } else {
    $('modal-bab-judul').textContent = 'Buat Bab Baru';
    $('btn-submit-bab').textContent = 'Mulai Menulis →';
    $('input-judul-bab').value = `Bab ${buku.bab.length + 1}`;
    $('input-target-bab').value = buku.targetKata || 1000;
    $('input-mode-bab-awal').value = 'advance';
  }

  $('modal-bab-form').classList.remove('hidden');
  $('input-judul-bab').focus();
}

// ================= EVENT LISTENER GLOBAL =================
document.addEventListener('click', (e) => {
  const t = e.target;

  if (!t.closest('.menu-dots-wrap')) {
    $('dropdown-opsi-buku')?.classList.add('hidden');
  }

  if (t.closest('#btn-undo-aksi') && undoSnapshot) {
    const buku = bukuAktif();
    if (buku) {
      if (Array.isArray(undoSnapshot) && undoSnapshot[0]?.outlines !== undefined) {
        buku.bab = undoSnapshot;
        simpan();
        renderDaftarBabWorkspace();
      } else if (babAktif()) {
        babAktif().outlines = undoSnapshot;
        simpan();
        perbaruiProgresBab();
        terapkanTampilanModeBab();
      }
    }
    undoSnapshot = null;
    $('notifikasi-workspace')?.classList.add('hidden');
  }

  if (t.closest('#btn-export-json')) exportBackupJSON();
  if (t.closest('#btn-import-json')) $('input-import-json').click();
  if (t.closest('#btn-tutup-import') || t.closest('#btn-batal-import')) {
    $('modal-import-backup').classList.add('hidden');
    $('input-import-json').value = '';
    pendingImportBooks = [];
  }
  if (t.closest('#btn-import-merge')) terapkanImportBackup('merge');
  if (t.closest('#btn-import-replace')) terapkanImportBackup('replace');

  if (t.closest('#btn-tambah-buku')) bukaFormBuku(false);
  if (t.closest('#btn-tutup-buat') || t.closest('#btn-batal-buat')) $('modal-buat-buku').classList.add('hidden');

  if (t.classList.contains('warna-opsi')) {
    document.querySelectorAll('.warna-opsi').forEach((b) => b.classList.remove('active'));
    t.classList.add('active');
    warnaSampul = t.dataset.color;
  }

  if (t.closest('#btn-hapus-cover')) {
    coverBase64 = '';
    $('input-cover').value = '';
    $('preview-cover-box').classList.add('hidden');
  }

  if (t.closest('#btn-menu-titik-tiga')) {
    $('dropdown-opsi-buku').classList.toggle('hidden');
  }
  if (t.closest('#btn-opsi-edit-buku')) {
    $('dropdown-opsi-buku').classList.add('hidden');
    bukaFormBuku(true);
  }
  if (t.closest('#btn-opsi-hapus-buku') && bukuAktif()) {
    $('dropdown-opsi-buku').classList.add('hidden');
    $('teks-konfirmasi-hapus-buku').textContent = `Apakah Anda yakin ingin menghapus "${bukuAktif().judul}" beserta seluruh isinya?`;
    $('modal-hapus-buku').classList.remove('hidden');
  }
  if (t.closest('#btn-tutup-hapus-buku') || t.closest('#btn-batal-hapus-buku')) {
    $('modal-hapus-buku').classList.add('hidden');
  }
  if (t.closest('#btn-konfirmasi-hapus-buku') && idBukuAktif) {
    window.CloudSync?.deleteBook(idBukuAktif);
    daftarBuku = daftarBuku.filter((b) => b.id !== idBukuAktif);
    simpan();
    $('modal-hapus-buku').classList.add('hidden');
    idBukuAktif = null;
    renderRakBuku();
    tampilkanView('view-rak');
    tampilkanToastRak('Buku berhasil dihapus.');
  }

  if (t.closest('#btn-kembali-rak')) {
    renderRakBuku();
    tampilkanView('view-rak');
  }
  const tabBtn = t.closest('.ws-tab');
  if (tabBtn) {
    aktifkanTabWorkspace(tabBtn.dataset.tab);
  }

  if (t.closest('#btn-tambah-bab')) bukaFormBab(false);
  if (t.closest('#btn-edit-meta-bab')) bukaFormBab(true);
  if (t.closest('#btn-tutup-bab-form') || t.closest('#btn-batal-bab-form')) $('modal-bab-form').classList.add('hidden');
  if (t.closest('#btn-kembali-daftar-bab')) {
    idBabAktif = null;
    tampilkanDaftarBabSubview();
  }
  if (t.closest('#btn-mode-normal')) ubahModeBab('normal');
  if (t.closest('#btn-mode-advance')) ubahModeBab('advance');
  if (t.closest('#btn-add-paragraf-normal') && babAktif()) {
    babAktif().outlines[0].paragraf.push('');
    simpan();
    renderEditorModeNormal();
    const editors = document.querySelectorAll('#daftar-paragraf-normal .paragraf-editor');
    if (editors.length) editors[editors.length - 1].focus();
  }

  if (t.closest('#btn-format-italic')) toggleItalicAktif();
  if (t.closest('#btn-sisip-istilah')) sisipPemicuIstilah();
  if (t.closest('#btn-terapkan-bab')) terapkanStatusSelesaiBab();

  if (t.closest('#btn-toggle-kertas')) {
    const paper = $('preview-paper');
    const jadiTerang = paper.classList.toggle('paper-light');
    t.textContent = jadiTerang ? 'Kertas Gelap' : 'Kertas Putih';
  }

  if (t.closest('#btn-salin-novel') && bukuAktif() && babAktif()) {
    const markupFinal = dapatkanTeksFinalBab(bukuAktif(), babAktif());
    const teksPolos = stripItalicTags(markupFinal);
    const htmlRich = markupFinal
      .split(/\n\n+/)
      .map((p) => `<p>${renderMarkupFinalHTML(p)}</p>`)
      .join('');

    const tampilkanToast = () => {
      $('notifikasi-salin').classList.remove('hidden');
      setTimeout(() => $('notifikasi-salin').classList.add('hidden'), 3000);
    };

    if (navigator.clipboard && window.ClipboardItem) {
      const item = new ClipboardItem({
        'text/plain': new Blob([teksPolos], { type: 'text/plain' }),
        'text/html': new Blob([htmlRich], { type: 'text/html' })
      });
      navigator.clipboard.write([item]).then(tampilkanToast).catch(() => {
        navigator.clipboard.writeText(teksPolos).then(tampilkanToast);
      });
    } else {
      navigator.clipboard.writeText(teksPolos).then(tampilkanToast);
    }
  }

  if (t.closest('#btn-unduh-txt') && bukuAktif() && babAktif()) {
    const bab = babAktif();
    const isi = `${bab.judul}\n\n${stripItalicTags(dapatkanTeksFinalBab(bukuAktif(), bab))}`;
    unduhFileTeks(`${bab.judul.replace(/[^a-z0-9]/gi, '_')}.txt`, 'text/plain;charset=utf-8', isi);
  }

  if (t.closest('#btn-unduh-word') && bukuAktif() && babAktif()) {
    const bab = babAktif();
    const teksFinal = dapatkanTeksFinalBab(bukuAktif(), bab);
    const paragrafHTML = teksFinal
      .split(/\n\n+/)
      .map((p) => `<p style="text-indent: 2em; margin-bottom: 12pt; line-height: 1.6; color: #000000; font-family: 'Times New Roman', serif; font-size: 12pt;">${renderMarkupFinalHTML(p)}</p>`)
      .join('');

    const docHTML = `
      <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
      <head><meta charset='utf-8'><title>${escapeHTML(bab.judul)}</title></head>
      <body style="color: #000000;">
        <h2 style="text-align: center; color: #000000; font-family: 'Times New Roman', serif;">${escapeHTML(bab.judul)}</h2>
        ${paragrafHTML}
      </body></html>
    `;
    unduhFileTeks(`${bab.judul.replace(/[^a-z0-9]/gi, '_')}.doc`, 'application/msword', '\ufeff' + docHTML);
  }
});

$('input-import-json')?.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) prosesFileImportJSON(file);
});

$('select-bab-pratinjau')?.addEventListener('change', (e) => {
  idBabAktif = e.target.value;
  muatFilterOutlinePratinjau();
  renderKontenPreview('ALL');
});

$('select-filter-preview')?.addEventListener('change', (e) => {
  renderKontenPreview(e.target.value);
});

$('input-cover')?.addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const scale = img.width > 300 ? 300 / img.width : 1;
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      coverBase64 = canvas.toDataURL('image/jpeg', 0.8);
      $('preview-cover-img').src = coverBase64;
      $('preview-cover-box').classList.remove('hidden');
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

$('form-buku-baru')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const judul = $('input-judul').value.trim();
  if (!judul) return;

  const dataForm = {
    judul,
    status: $('input-status').value,
    targetKata: parseInt($('input-target').value, 10) || 1000,
    warna: warnaSampul,
    cover: coverBase64,
    blurb: $('input-blurb').value.trim()
  };

  if (modeEditBuku && bukuAktif()) {
    Object.assign(bukuAktif(), dataForm);
    simpan();
    $('modal-buat-buku').classList.add('hidden');
    $('ws-judul-buku').textContent = bukuAktif().judul;
    const statusEl = $('ws-status-buku');
    statusEl.textContent = bukuAktif().status;
    statusEl.className = `status-badge ${bukuAktif().status === 'On-Going' ? 'status-ongoing' : bukuAktif().status === 'Tamat' ? 'status-tamat' : ''}`;
    tampilkanToastWorkspace('Informasi buku diperbarui.');
  } else {
    const bukuBaru = normalisasiBuku({
      id: Date.now().toString(),
      ...dataForm,
      catatanAlur: '',
      tokoh: [],
      istilah: [],
      bab: [],
      dibuatPada: new Date().toISOString()
    });
    daftarBuku.unshift(bukuBaru);
    simpan();
    renderRakBuku();
    $('modal-buat-buku').classList.add('hidden');
    bukaWorkspaceBuku(bukuBaru.id, 'tokoh');
  }
});

$('input-warna-tokoh-custom')?.addEventListener('input', (e) => {
  const buku = bukuAktif();
  if (!buku) return;
  warnaTokoh = e.target.value;
  renderPaletTokoh(buku);
  const cek = cekWarnaTokoh(warnaTokoh, buku.tokoh);
  setErrorTokoh(cek.valid ? '' : cek.pesan);
});

$('form-tambah-tokoh')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const buku = bukuAktif();
  if (!buku) return;

  const nama = formatKapital($('input-nama-tokoh').value);
  if (!nama) return;

  const duplikat = buku.tokoh.some(
    (t) => t.nama.toLowerCase() === nama.toLowerCase() || t.alias.some((a) => a.toLowerCase() === nama.toLowerCase())
  );
  if (duplikat) return setErrorTokoh(`Tokoh atau alias "${nama}" sudah terdaftar.`);

  const cek = cekWarnaTokoh(warnaTokoh, buku.tokoh);
  if (!cek.valid) return setErrorTokoh(cek.pesan);

  setErrorTokoh('');
  const tokohBaru = { id: Date.now().toString(), nama, warna: warnaTokoh, alias: [] };
  buku.tokoh.push(tokohBaru);
  expandedTokohId = tokohBaru.id;
  simpan();

  $('input-nama-tokoh').value = '';
  warnaTokoh = warnaTersedia(buku.tokoh);
  $('input-warna-tokoh-custom').value = warnaTokoh;
  renderPaletTokoh(buku);
  renderDaftarTokoh(buku);
});

$('form-tambah-istilah')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const buku = bukuAktif();
  if (!buku) return;

  const kata = $('input-kata-istilah').value.trim().replace(/\s+/g, ' ');
  const keterangan = $('input-ket-istilah').value.trim();
  if (!kata) return;

  const sudahAda = buku.istilah.some((ist) => ist.kata.toLowerCase() === kata.toLowerCase());
  if (sudahAda) return setErrorIstilah(`Istilah "${kata}" sudah terdaftar di buku ini.`);

  setErrorIstilah('');
  buku.istilah.push({
    id: Date.now().toString(),
    kata,
    keterangan
  });

  $('input-kata-istilah').value = '';
  $('input-ket-istilah').value = '';
  simpan();
  renderDaftarIstilah(buku);
});

$('form-bab')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const buku = bukuAktif();
  if (!buku) return;

  const judul = $('input-judul-bab').value.trim();
  const targetKata = parseInt($('input-target-bab').value, 10) || 1000;
  const modeDipilih = $('input-mode-bab-awal').value === 'normal' ? 'normal' : 'advance';
  if (!judul) return;

  if (modeEditBab && babAktif()) {
    babAktif().judul = judul;
    babAktif().targetKata = targetKata;
    simpan();
    $('modal-bab-form').classList.add('hidden');
    ubahModeBab(modeDipilih);
    bukaEditorBabWorkspace(babAktif().id);
  } else {
    const babBaru = {
      id: Date.now().toString(),
      judul,
      targetKata,
      status: 'Draft',
      mode: modeDipilih,
      outlines:
        modeDipilih === 'normal'
          ? [{ id: `${Date.now()}_n`, judul: 'Isi Cerita', expanded: true, paragraf: [''] }]
          : [],
      teksFinal: ''
    };
    buku.bab.push(babBaru);
    simpan();
    $('modal-bab-form').classList.add('hidden');
    bukaEditorBabWorkspace(babBaru.id);
  }
});

$('form-tambah-outline')?.addEventListener('submit', (e) => {
  e.preventDefault();
  const bab = babAktif();
  if (!bab) return;

  const judulOutline = $('input-judul-outline').value.trim();
  if (!judulOutline) return;

  bab.outlines.push({
    id: Date.now().toString(),
    judul: judulOutline,
    expanded: true,
    paragraf: ['']
  });

  $('input-judul-outline').value = '';
  simpan();
  perbaruiProgresBab();
  renderDaftarOutline();
});

// ================= JEMBATAN SINKRONISASI CLOUD <-> LOKAL =================
window.WriterSyncBridge = {
  getBooks: () => daftarBuku,
  applyCloudBooks: async (cloudBooks) => {
    sedangTerimaDariCloud = true;
    try {
      const mapLokal = new Map(daftarBuku.map((b) => [b.id, b]));
      cloudBooks.forEach((cb) => {
        const norm = normalisasiBuku(cb);
        const lokal = mapLokal.get(norm.id);
        if (!lokal || (norm.updatedAt || 0) >= (lokal.updatedAt || 0)) {
          mapLokal.set(norm.id, norm);
        }
      });
      daftarBuku = Array.from(mapLokal.values()).sort((a, b) => a.urutan - b.urutan);
      await simpan();

      if (!$('view-rak').classList.contains('hidden')) {
        renderRakBuku();
      } else if (bukuAktif()) {
        $('catatan-alur-editor').innerHTML = bukuAktif().catatanAlur || '';
        rapikanPenomoranAlur();
        renderDaftarTokoh(bukuAktif());
        renderDaftarIstilah(bukuAktif());
        renderDaftarBabWorkspace();
      }
    } finally {
      sedangTerimaDariCloud = false;
    }
  }
};

$('btn-akun-sync')?.addEventListener('click', () => {
  $('error-cloud')?.classList.add('hidden');
  $('modal-akun-cloud')?.classList.remove('hidden');
});
$('btn-tutup-akun')?.addEventListener('click', () => $('modal-akun-cloud')?.classList.add('hidden'));

$('form-login-cloud')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!window.CloudSync) return;
  try {
    $('error-cloud').classList.add('hidden');
    await window.CloudSync.login($('input-email-cloud').value.trim(), $('input-pass-cloud').value);
    $('modal-akun-cloud').classList.add('hidden');
    tampilkanToastRak('Berhasil masuk & terhubung ke Firebase!');
  } catch (err) {
    $('error-cloud').textContent = `Gagal masuk: ${err.message}`;
    $('error-cloud').classList.remove('hidden');
  }
});

$('btn-daftar-cloud')?.addEventListener('click', async () => {
  if (!window.CloudSync) return;
  try {
    $('error-cloud').classList.add('hidden');
    await window.CloudSync.register($('input-email-cloud').value.trim(), $('input-pass-cloud').value);
    $('modal-akun-cloud').classList.add('hidden');
    tampilkanToastRak('Akun berhasil dibuat & data mulai disinkronkan!');
  } catch (err) {
    $('error-cloud').textContent = `Gagal mendaftar: ${err.message}`;
    $('error-cloud').classList.remove('hidden');
  }
});

$('btn-sync-paksa')?.addEventListener('click', async () => {
  if (window.CloudSync) {
    await window.CloudSync.forceSync();
    tampilkanToastRak('Sinkronisasi manual selesai.');
  }
});

$('btn-logout-cloud')?.addEventListener('click', async () => {
  if (window.CloudSync) {
    await window.CloudSync.logout();
    $('modal-akun-cloud').classList.add('hidden');
    tampilkanToastRak('Keluar dari akun cloud.');
  }
});

inisialisasiAplikasi();