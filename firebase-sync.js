import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  getDocs,
  onSnapshot
} from 'https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js';

// ================= GANTI BAGIAN INI DENGAN CONFIG FIREBASE ANDA =================
const firebaseConfig = {
  apiKey: "AIzaSyB7FUV4bA32quAfF0b6Oxw_MdXz3K-ZeAc",
  authDomain: "writerapp-c78e3.firebaseapp.com",
  projectId: "writerapp-c78e3",
  storageBucket: "writerapp-c78e3.firebasestorage.app",
  messagingSenderId: "936071498898",
  appId: "1:936071498898:web:12bf1059b28e74e2746a4b",
  measurementId: "G-8YNGT1R7FZ"
};
// ===============================================================================

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let currentUser = null;
let unsubscribeBooks = null;
let syncTimer = null;

function setStatusUI(teksTombol, teksDetail) {
  const btn = document.getElementById('btn-akun-sync');
  const detail = document.getElementById('cloud-sync-detail');
  if (btn) btn.textContent = teksTombol;
  if (detail && teksDetail) detail.textContent = teksDetail;
}

async function pushBukuKeCloud(buku) {
  if (!currentUser || !buku?.id) return;
  const ref = doc(db, 'users', currentUser.uid, 'books', String(buku.id));
  await setDoc(ref, { ...buku, updatedAt: buku.updatedAt || Date.now() }, { merge: true });
}

async function hapusBukuDiCloud(bookId) {
  if (!currentUser || !bookId) return;
  const ref = doc(db, 'users', currentUser.uid, 'books', String(bookId));
  await deleteDoc(ref);
}

// Sinkronisasi dua arah saat login atau saat tombol Sinkronkan Sekarang ditekan
async function sinkronisasiAwal(user) {
  setStatusUI('Menyinkronkan...', 'Menggabungkan data lokal & cloud...');
  const colRef = collection(db, 'users', user.uid, 'books');
  const snap = await getDocs(colRef);

  const cloudMap = new Map();
  const cloudList = [];
  snap.forEach((d) => {
    const data = d.data();
    cloudMap.set(d.id, data);
    cloudList.push(data);
  });

  // Tarik pembaruan yang lebih baru dari Cloud ke Lokal
  if (window.WriterSyncBridge && cloudList.length > 0) {
    await window.WriterSyncBridge.applyCloudBooks(cloudList);
  }

  // Unggah buku lokal yang belum ada atau lebih baru ke Cloud
  const lokalList = window.WriterSyncBridge?.getBooks() || [];
  for (const bukuLokal of lokalList) {
    const bukuCloud = cloudMap.get(bukuLokal.id);
    const waktuLokal = bukuLokal.updatedAt || 0;
    const waktuCloud = bukuCloud?.updatedAt || 0;

    if (!bukuCloud || waktuLokal > waktuCloud) {
      await pushBukuKeCloud(bukuLokal);
    }
  }

  const jam = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  setStatusUI('Cloud Aktif', `Tersinkron (${jam})`);
}

function mulaiListenerRealtime(user) {
  if (unsubscribeBooks) unsubscribeBooks();
  const colRef = collection(db, 'users', user.uid, 'books');

  unsubscribeBooks = onSnapshot(
    colRef,
    (snapshot) => {
      if (snapshot.metadata.hasPendingWrites) return;

      const booksDariCloud = [];
      snapshot.forEach((docSnap) => booksDariCloud.push(docSnap.data()));

      if (window.WriterSyncBridge && booksDariCloud.length > 0) {
        window.WriterSyncBridge.applyCloudBooks(booksDariCloud);
      }
      const jam = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
      setStatusUI('Cloud Aktif', `Tersinkron (${jam})`);
    },
    () => {
      setStatusUI('Cloud (Offline)', 'Menunggu koneksi internet...');
    }
  );
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  const formLogin = document.getElementById('form-login-cloud');
  const panelLogin = document.getElementById('panel-sudah-login');
  const emailSpan = document.getElementById('cloud-user-email');

  if (user) {
    formLogin?.classList.add('hidden');
    panelLogin?.classList.remove('hidden');
    if (emailSpan) emailSpan.textContent = user.email;

    try {
      await sinkronisasiAwal(user);
      mulaiListenerRealtime(user);
    } catch {
      setStatusUI('Cloud (Offline)', 'Tersimpan lokal, akan sync saat online');
    }
  } else {
    if (unsubscribeBooks) unsubscribeBooks();
    formLogin?.classList.remove('hidden');
    panelLogin?.classList.add('hidden');
    setStatusUI('Sync Cloud (Login)', 'Belum masuk akun');
  }
});

window.CloudSync = {
  schedulePushAll(books) {
    if (!currentUser) return;
    setStatusUI('Menyimpan...', 'Mengunggah perubahan ke cloud...');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        for (const b of books) {
          await pushBukuKeCloud(b);
        }
        const jam = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        setStatusUI('Cloud Aktif', `Tersinkron (${jam})`);
      } catch {
        setStatusUI('Cloud (Offline)', 'Menunggu koneksi internet...');
      }
    }, 2000);
  },
  deleteBook(bookId) {
    hapusBukuDiCloud(bookId).catch(() => {});
  },
  async login(email, pass) {
    await signInWithEmailAndPassword(auth, email, pass);
  },
  async register(email, pass) {
    await createUserWithEmailAndPassword(auth, email, pass);
  },
  async logout() {
    await signOut(auth);
  },
  async forceSync() {
    if (currentUser) await sinkronisasiAwal(currentUser);
  }
};