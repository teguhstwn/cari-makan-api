# [Feature] Implementasi Redis Caching untuk Pencarian Tempat Makan Berdasarkan Titik Koordinat

## Deskripsi Tugas
Tugas ini bertujuan untuk mengimplementasikan sistem caching menggunakan Redis untuk endpoint pencarian tempat makan terdekat (`getNearbyPlaces`). Tujuan utamanya adalah untuk mengurangi beban server dan database/API pihak ketiga ketika banyak user melakukan pencarian di lokasi yang berdekatan dalam rentang waktu 1 jam.

## Instruksi Implementasi (Untuk Junior Programmer)
Ikuti tahapan-tahapan di bawah ini secara berurutan. Pastikan untuk memahami logic di baliknya dan melakukan testing secara lokal pada setiap tahap yang sudah selesai.

### Tahap 1: Instalasi Redis dan Dependensi Node
Kita perlu menghubungkan aplikasi Node.js/Express kita dengan server Redis.
1. Pastikan server Redis sudah terinstall dan berjalan di environment lokal kamu. (Jika menggunakan Docker, kamu bisa menjalankan: `docker run -d -p 6379:6379 redis`).
2. Install package `redis` untuk Node.js melalui terminal di root folder project:
   ```bash
   npm install redis
   ```
   *(Catatan: Package `redis` versi 4 ke atas sudah mendukung promise dan built-in TypeScript types, jadi kita menggunakan versi terbaru).*
3. Tambahkan environment variable untuk URL Redis di file `.env` kamu (contoh: `REDIS_URL=redis://localhost:6379`).

### Tahap 2: Membuat Koneksi ke Redis
Buat module khusus untuk mengatur koneksi ke Redis agar rapi dan bisa di-import dari berbagai file.
1. Buat file baru, misalnya di `src/config/redis.ts` (atau `.js` jika tidak menggunakan TS).
2. Tulis kode untuk menginisialisasi client Redis:
   ```typescript
   import { createClient } from 'redis';

   // Inisialisasi client
   const redisClient = createClient({
     url: process.env.REDIS_URL || 'redis://localhost:6379'
   });

   // Handle event untuk debugging
   redisClient.on('error', (err) => console.error('Redis Client Error:', err));
   redisClient.on('connect', () => console.log('Berhasil terhubung ke Redis'));

   // Pastikan memanggil redisClient.connect() saat aplikasi pertama kali berjalan 
   // (Misalnya di file index.ts/server.ts utama: await redisClient.connect(); )

   export default redisClient;
   ```

### Tahap 3: Membuat Logic Pembulatan Koordinat (Helper)
Kita ingin user yang berada pada jarak sangat dekat (radius ~111 meter) dianggap berada di titik yang sama untuk keperluan caching. Perbedaan koordinat `0.001` derajat di bumi kira-kira sama dengan 111 meter.
1. Buat fungsi helper (misalnya di `src/utils/geoUtils.ts`).
2. Fungsi ini harus menerima angka desimal (latitude/longitude) dan mengembalikan angka yang dibulatkan ke 3 angka di belakang koma.
   ```typescript
   export const roundCoordinate = (coord: number): number => {
     // Membulatkan ke 3 angka desimal (contoh: -6.12345 -> -6.123)
     return Math.round(coord * 1000) / 1000;
   };
   ```

### Tahap 4: Implementasi Controller Express dan Caching pada `getNearbyPlaces`
Sekarang, kita integrasikan Redis ke dalam logic controller pencarian.
1. Buka file controller yang menangani `getNearbyPlaces`.
2. Import `redisClient` yang sudah dibuat di Tahap 2, dan `roundCoordinate` dari Tahap 3.
3. Terapkan alur logic caching di dalam fungsi controller:
   - Ambil `latitude` dan `longitude` dari *request query*.
   - Bulatkan kedua nilai tersebut menggunakan helper: 
     ```typescript
     const latRounded = roundCoordinate(Number(lat));
     const lngRounded = roundCoordinate(Number(lng));
     ```
   - Buat `cacheKey` yang seragam dan unik: 
     ```typescript
     const cacheKey = `places:${latRounded}:${lngRounded}`;
     ```
   - **Cek Cache**: `const cachedData = await redisClient.get(cacheKey);`
   - **Jika ada (Cache Hit)**: `cachedData` berbentuk string, gunakan `JSON.parse(cachedData)` dan langsung `res.json()` ke user. Jangan teruskan proses.
   - **Jika tidak ada (Cache Miss)**: Lanjutkan fetch data ke database atau API eksternal seperti biasa.
   - **Simpan ke Cache**: Setelah data berhasil didapat dari database/API, simpan ke Redis sebelum dikirim ke user. Set waktu kedaluwarsa (expiry) selama 1 jam (3600 detik):
     ```typescript
     await redisClient.set(cacheKey, JSON.stringify(dataDariDB), { EX: 3600 });
     ```

### Tahap 5: Logic Promise Deduping (Mencegah Cache Stampede)
*Cache Stampede* adalah situasi berbahaya dimana cache tiba-tiba kosong/expired, dan di detik yang sama ada *puluhan request* masuk untuk koordinat tersebut. Karena cache kosong, puluhan request ini akan menembak Database/API secara bersamaan. Kita mencegah ini dengan Promise Deduping.
1. Buat sebuah *in-memory Map* di level module (di luar fungsi controller) agar tidak hilang saat request selesai.
   ```typescript
   // Di bagian atas file controller
   const promiseMap = new Map<string, Promise<any>>();
   ```
2. Modifikasi logic pada Tahap 4 (di bagian setelah **Cache Miss** dan sebelum fetch ke DB):
   - Cek apakah sudah ada promise (proses fetch) yang sedang berjalan untuk `cacheKey` tersebut.
     ```typescript
     if (promiseMap.has(cacheKey)) {
       // Jika ada request lain yang sedang fetch data untuk titik ini, 
       // cukup tunggu hasilnya saja, jangan hit DB lagi.
       const data = await promiseMap.get(cacheKey);
       return res.json(data);
     }
     ```
   - Jika tidak ada di `promiseMap`, bungkus proses fetch data dan penyimpanan ke Redis ke dalam Promise baru. Simpan promise ini ke `promiseMap`.
     ```typescript
     const fetchPromise = (async () => {
        try {
            // 1. Fetch data original dari DB / API
            const freshData = await fetchDataDariDB(latRounded, lngRounded);
            
            // 2. Simpan ke Redis
            await redisClient.set(cacheKey, JSON.stringify(freshData), { EX: 3600 });
            
            return freshData;
        } finally {
            // 3. Blok 'finally' akan selalu dieksekusi baik proses sukses maupun error.
            // Hapus promise dari map agar request selanjutnya tidak terkunci (bisa mencoba fetch ulang jika error).
            promiseMap.delete(cacheKey);
        }
     })();
     
     // Daftarkan ke Map agar request concurrent berikutnya bisa nebeng
     promiseMap.set(cacheKey, fetchPromise);
     
     // Tunggu hasil eksekusi promise yang kita buat
     const data = await fetchPromise;
     return res.json(data);
     ```

## Kriteria Penerimaan (Acceptance Criteria)
- [ ] Redis terkoneksi tanpa error saat aplikasi dijalankan.
- [ ] Request kedua pada koordinat yang sama (atau berbeda sedikit, dalam radius < 111m) mengembalikan response yang jauh lebih cepat (seharusnya < 50ms) dan tidak mengeksekusi query database.
- [ ] Data cache terhapus otomatis setelah 1 jam.
- [ ] *Promise Deduping* berjalan dengan baik (Bisa disimulasikan dengan fitur tools simulasi load testing pada endpoint dengan koordinat yang sama). Hanya boleh ada 1 query ke database per *cache-miss*.
