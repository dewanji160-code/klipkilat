# ⚡ KlipKilat — AI Auto Clip & Edit

Ubah video panjang (podcast, stream, vlog) jadi klip pendek vertikal 9:16 yang siap upload ke TikTok, Reels, atau Shorts.

**Fiturnya:**
- 🎙️ Transkrip otomatis pakai Whisper. Bisa jalan **langsung di browser (gratis)** atau lewat Groq/OpenAI biar lebih cepat
- 🧠 AI milih momen paling viral dan kasih skor (Groq, OpenAI, Claude, atau provider lain yang kompatibel sama OpenAI). Ada juga **mode dasar tanpa API key**
- ✂️ 3 layout 9:16: **video utuh + blur**, **crop penuh + auto-reframe ngikutin wajah**, dan **facecam atas + gameplay bawah**
- 🖱️ **Geser & zoom video langsung di preview** pakai mouse (drag + scroll)
- 🏷️ **Layer ala CapCut**: logo/gambar channel, teks bebas, end card "Follow buat part selanjutnya!". Bisa digeser, diubah ukuran, transparansi, diatur kapan munculnya, dan dipasang di semua klip atau klip tertentu aja
- 💬 Subtitle animasi kata per kata (4 preset: Bold, Karaoke, Clean, Neon), emoji otomatis, judul hook di atas
- ⏱️ **Atur subtitle sepuasnya**: geser timing & kecepatan semua subtitle, **Mode Ketuk** (ketuk tiap kalimat baru sambil video jalan), set tiap baris mulai/selesai, ketik ulang teksnya, hapus, atau tambah baris sendiri buat omongan yang ga ketangkep
- ✏️ Atur ulang mulai/selesai klip, benerin teks subtitle, tambah klip manual
- ⬇️ Export MP4 frame-akurat (gambar & suara selalu utuh), sampai 2× lebih cepat dari durasi klip, + file subtitle `.srt`
- 🔒 Videonya **ga diupload ke server mana pun**. Semua diproses di browser

Ga ada server, ga ada build step. Cukup HTML + CSS + JavaScript.

---

## 🚀 Cara online-in pakai GitHub Pages (gratis)

1. Bikin repository baru di GitHub, misalnya `klipkilat` (set **Public**).
2. Klik **Add file → Upload files**, terus tarik **semua isi folder ini** (`index.html`, `README.md`, `.nojekyll`, folder `css`, folder `js`). Pastiin `index.html` ada di paling luar, jangan di dalam subfolder.
3. Klik **Commit changes**.
4. Buka **Settings → Pages**. Di bagian *Build and deployment*, pilih **Source: Deploy from a branch**, branch **main**, folder **/ (root)**, lalu **Save**.
5. Tunggu 1–2 menit, terus buka `https://USERNAME-LU.github.io/klipkilat/`. Beres!

> ⚠️ Jangan buka `index.html` dengan cara klik dua kali (alamatnya `file://`), karena browser bakal ngeblokir modul JavaScript-nya. Buka lewat GitHub Pages, atau jalanin server lokal:
> ```bash
> cd klipkilat
> python -m http.server 8000
> # buka http://localhost:8000
> ```

---

## 🔑 Biar AI-nya lebih pinter (opsional)

Tanpa API key, aplikasi tetap jalan pakai **mode dasar**: momen dipilih dari aturan sederhana (ada pertanyaan di awal, kata-kata pemancing emosi, tempo bicara, dll). Hasilnya lumayan, tapi AI beneran jauh lebih bagus.

**Rekomendasi: Groq (gratis)**
1. Daftar di https://console.groq.com, lalu bikin API key di menu **API Keys**.
2. Di KlipKilat klik **⚙ Setting**, pilih **Groq**, tempel key-nya, terus **Simpan**.
3. Bonus: di halaman upload, pilih **Mesin transkrip → Groq Whisper**. Transkripnya jadi jauh lebih cepat dan akurat dibanding versi lokal.

Provider lain yang didukung: OpenAI, Claude (Anthropic), dan yang kompatibel sama OpenAI (OpenRouter, Google Gemini, dll), cukup isi Base URL + model.

> Key disimpan di `localStorage` browser lu sendiri dan dikirim langsung ke provider. Jangan pakai key orang lain di komputer umum.

---

## 💡 Tips & batasan

- **Browser terbaik: Chrome atau Edge di laptop/PC.** Firefox bisa, tapi hasil export-nya WebM. Safari kurang stabil.
- **Durasi video:** paling enak di bawah 30 menit. Video 1 jam masih bisa, tapi transkrip lokal bakal lama dan makan RAM. Pakai Groq Whisper buat video panjang.
- **Transkrip lokal:** pertama kali dipakai, model Whisper di-download dulu (~80MB untuk Base). Abis itu disimpan di cache. Kalau laptop lu ada GPU dan browser support WebGPU, prosesnya otomatis lebih cepat.
- **Transkrip disimpan otomatis.** Kalau lu upload video yang sama lagi, ga perlu nunggu transkrip ulang.
- **Export:** biasanya lebih cepat dari durasi klipnya. Kalau lu pindah tab, export otomatis **pause** (judul tab berubah jadi ⏸), terus lanjut sendiri pas lu balik. Hasilnya tetap utuh.
- **Subtitle telat dari omongan?** Buka tab **Teks**, geser slider timing ke kiri. Kalau cuma satu-dua kalimat yang meleset, pakai tombol ◀ ▶ di daftar baris. Transkrip dari **Groq Whisper** timing-nya lebih pas dibanding mode lokal.
- **Logo & layer** disimpan di browser, jadi besok tinggal pakai lagi. Pakai PNG transparan biar logonya rapi.
- **Link YouTube** ga bisa langsung ditempel karena browser ngeblokir akses ke YouTube dari web statis. Download videonya dulu, baru upload.
- **Auto-reframe wajah** paling bagus buat video yang wajahnya kelihatan jelas (podcast, vlog). Kalau hasilnya kurang pas, geser aja videonya langsung di preview.
- **Video game:** pakai layout **Utuh + blur** atau **Facecam + game**. Di layout facecam, geser kotak hijau di tab **Video** ke muka streamer.

---

## 🗂️ Struktur file

```
index.html            Halaman utama
css/style.css         Tampilan
js/app.js             Logika utama, UI, preview, export
js/transcribe.js      Transkrip (Whisper lokal / Groq / OpenAI)
js/whisper-worker.js  Whisper yang jalan di background browser
js/audio.js           Ambil & potong audio dari video
js/ai.js              AI pemilih momen + mode dasar
js/render.js          Gambar frame 9:16, layout, subtitle, layer, deteksi wajah
js/export.js          Mesin export MP4 (WebCodecs)
js/vendor/            Library mp4-muxer (MIT)
```

## 🔄 Cara update ke versi baru

Buka repo di GitHub, masuk ke folder tempat `index.html` lu berada, klik **Add file → Upload files**, terus tarik semua isi folder versi baru. File yang namanya sama bakal otomatis ketimpa. Klik **Commit changes**, tunggu 1–2 menit, terus refresh web lu (Ctrl+Shift+R).

Library yang dipakai (diambil otomatis dari CDN): [transformers.js](https://github.com/huggingface/transformers.js) buat Whisper, dan [MediaPipe](https://ai.google.dev/edge/mediapipe) buat deteksi wajah.

## 🛣️ Ide pengembangan

- Download langsung dari link YouTube (butuh backend kecil, misalnya yt-dlp di server)
- Render di server pakai FFmpeg biar export lebih cepat dan bisa jalan di HP
- Musik latar, zoom dinamis otomatis, stiker
- Potong bagian tengah klip / hapus jeda hening otomatis
- Akun user + sistem kredit kalau mau dijadiin bisnis
