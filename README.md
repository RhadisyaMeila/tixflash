# TixFlash: Tiket Konser Flash Sale di atas Database Terdistribusi

Aplikasi web tiket konser flash sale yang berjalan di atas **database terdistribusi**: 3 shard PostgreSQL (Docker Compose) dengan lapisan API Express yang berperan sebagai DDBMS ringan (shard router, query scatter-gather, dan koordinator Two-Phase Commit).

Proyek akhir mata kuliah Komputasi Paralel.

- Laporan (PDF): https://drive.google.com/file/d/1GL2aAYYyeoH6EGmshWiicVP22vlKfb0S/view?usp=sharing 
- Bukti Pengerjaan Praktikum: https://drive.google.com/drive/folders/1v434eGgjMnNU-kQqSs6Ftkm1mJ0blR1F?usp=sharing 
- Video presentasi: https://youtu.be/OdqniMMuQbQ 

## Fitur

- **Hash sharding** data pelanggan dengan `MD5(customer_id) mod N` (N = 1, 2, atau 3 shard).
- **Replikasi penuh** tabel referensi (`products`), ditulis atomik ke semua shard dengan 2PC.
- **Query satu shard** (`GET /customers/:id`) dan **scatter-gather** (`GET /customers`) dengan **agregasi lintas shard** (`GET /total-balance`).
- **Transaksi lintas shard dengan 2PC** (transfer saldo), lengkap dengan log keputusan koordinator (`coord.log`) dan **recovery** transaksi in-doubt.
- **Toleransi kegagalan**: hasil parsial saat shard mati (AP), penolakan penulisan terdistribusi (CP), dan failover baca replika.
- **Dashboard web** yang menampilkan status dan sebaran data tiap shard, label shard yang melayani, serta log 2PC.

## Arsitektur

```
Browser (Dashboard)
      |
      v
Express API  (shard router + scatter-gather + koordinator 2PC)
      |-- shard1  PostgreSQL :5433
      |-- shard2  PostgreSQL :5434
      '-- shard3  PostgreSQL :5435
```

### Desain data

| Data | Strategi | Kunci / alokasi | Alasan |
|---|---|---|---|
| `customers`, `accounts` | Hash sharding, co-located | `customer_id`, `MD5(id) mod N` | Besar dan tumbuh cepat; JOIN customer-akun tetap lokal |
| `orders` | Ikut shard customer | `customer_id`; `id` berupa UUID | Pembelian tiket satu transaksi lokal; UUID mencegah tabrakan ID antar shard |
| `products` (tiket) | Replikasi penuh ke semua shard | Salinan identik di tiap shard | Kecil, sering dibaca dan di-JOIN; tetap terbaca saat satu shard mati |
| Transfer saldo | 2PC | Shard asal dan tujuan | Butuh atomisitas lintas shard |

## Prasyarat

| Perangkat | Versi |
|---|---|
| Docker dan Docker Compose | terbaru (`docker compose version`) |
| Node.js | 18 atau lebih baru (`node -v`) |
| Git | opsional, untuk clone |

Perkiraan kebutuhan: RAM 8 GB dan ruang disk kosong 5 GB (image `postgres:16` sekitar 400 MB).

## Cara menjalankan

```bash
git clone https://github.com/RhadisyaMeila/tixflash.git
cd tixflash
npm install
docker compose up -d        # menyalakan 3 shard: port 5433, 5434, 5435
```

Tunggu sekitar 10 detik sampai PostgreSQL siap (`docker compose ps` harus menampilkan status running), lalu jalankan server dan isi data awal.

**Windows PowerShell**

```powershell
npm.cmd install                       # pakai npm.cmd bila skrip PowerShell diblokir
$env:PORT="3000"                      # opsional, ganti bila port 3000 terpakai
node server.js                        # terminal 1
```
```powershell
$env:BASE="http://localhost:3000"     # sesuaikan dengan PORT
node seed.js                          # terminal 2: 5 tiket + 100 customer
```

**macOS / Linux**

```bash
PORT=3000 node server.js              # terminal 1
BASE=http://localhost:3000 node seed.js   # terminal 2
```

Buka `http://localhost:3000` (atau sesuai `PORT`) di browser.

### Variabel lingkungan

| Variabel | Default | Fungsi |
|---|---|---|
| `PORT` | `3000` | Port server Express |
| `SHARD_COUNT` | `3` | Jumlah shard yang dipakai (1, 2, atau 3), untuk benchmark |
| `COMMIT_DELAY` | `0` | Jeda (ms) antara fase prepare dan commit 2PC, untuk simulasi crash |
| `AUTO_RECOVER` | aktif | Isi `0` untuk mematikan recovery otomatis saat server mulai |
| `BASE` (hanya `seed.js`) | `http://localhost:3000` | Alamat server tujuan seed |

> Setiap kali mengganti `SHARD_COUNT`, reset data lalu isi ulang karena distribusi data berubah:
> `docker compose down -v`, `docker compose up -d`, tunggu 10 detik, jalankan server, lalu `node seed.js`.

## Endpoint API

| Endpoint | Jenis | Keterangan |
|---|---|---|
| `GET /customers/:id` | Satu shard | Router menghitung shard dari `id`; respons memuat nomor `shard` |
| `GET /customers` | Scatter-gather | Query ke semua shard, hasil digabung; `down` berisi shard yang mati |
| `GET /total-balance` | Agregasi lintas shard | `SUM(balance)` per shard (map), dijumlahkan di API (reduce); `partial: true` bila ada shard mati |
| `GET /stats` | Status | Jumlah customer, order, dan produk per shard serta status hidup/mati |
| `GET /products` | Baca replika | Replika acak dengan failover |
| `POST /products` | Tulis replikasi | `{ "id", "name", "price", "venue" }`, ke semua shard lewat 2PC |
| `POST /customers` | Tulis satu shard | `{ "id", "name", "region" }` |
| `POST /transfer` | 2PC | `{ "from", "to", "amount" }` |
| `POST /buy` | Transaksi lokal | `{ "customer_id", "product_id", "qty" }`; JOIN lokal ke `products` |
| `POST /recover` | Recovery | Menyelesaikan transaksi prepared yang menggantung berdasarkan `coord.log` |

Contoh (PowerShell, gunakan `Invoke-RestMethod` untuk POST agar tanda kutip aman):

```powershell
curl.exe http://localhost:3000/customers/7
curl.exe http://localhost:3000/total-balance
Invoke-RestMethod -Method Post -Uri http://localhost:3000/transfer -ContentType 'application/json' -Body '{"from":1,"to":2,"amount":250000}'
```

## Simulasi kegagalan

**1. Shard mati**

```bash
docker compose stop shard2      # nyalakan kembali: docker compose start shard2
```

**2. Crash koordinator (transaksi in-doubt)**

```powershell
$env:AUTO_RECOVER="0"; $env:COMMIT_DELAY="45000"; node server.js
```

1. Kirim transfer lintas shard (misalnya customer 1 ke 2) dari dashboard.
2. Dalam 10 detik, matikan server dengan Ctrl+C.
3. Periksa transaksi menggantung: `docker compose exec shard2 psql -U postgres -d shop -c "SELECT gid, prepared FROM pg_prepared_xacts;"` (ulangi untuk shard lain) dan isi `coord.log`.
4. Jalankan server lagi tanpa jeda. Transfer baru pada akun yang sama akan tertahan (lock).
5. Pulihkan lewat `POST /recover` atau jalankan server tanpa `AUTO_RECOVER=0`.

**3. Node tidak merespons (partisi)**

```bash
docker compose pause shard2     # permintaan menunggu timeout 2 detik
docker compose unpause shard2
```

## Analisis CAP/PACELC per fitur

| Fitur | Saat node mati | CAP | PACELC |
|---|---|---|---|
| Baca satu customer | Ditolak bila shard pemilik mati | CP | PC/EC |
| Daftar customer, total saldo | Hasil parsial dengan penanda | AP | PA/EL |
| Baca katalog tiket | Failover ke replika lain | AP | PA/EL |
| Tulis katalog tiket | Ditolak (2PC butuh semua shard) | CP | PC/EC |
| Transfer lintas shard | Ditolak dan di-abort | CP | PC/EC |

## Benchmark

```bash
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```

Hasil pengukuran (20 koneksi, 15 detik, satu PC; semua shard, server, dan autocannon berbagi mesin yang sama):

| Endpoint | Shard | Req/sec (rata-rata) | Latensi rata-rata (ms) | Latensi p99 (ms) |
|---|---|---|---|---|
| `/customers/7` | 1 | 2.159 | ~9,3 (perkiraan) | tidak terekam |
| `/customers/7` | 2 | 2.107 | 8,98 | 14 |
| `/customers/7` | 3 | 1.932 | 9,85 | 15 |
| `/customers` | 1 | 1.600 | 12,01 | 16 |
| `/customers` | 2 | 1.252 | 15,49 | 21 |
| `/customers` | 3 | 975 | 20,03 | 26 |
| `/products` | 1 | 2.233 | 8,48 | 14 |
| `/products` | 2 | 2.067 | 9,19 | 16 |
| `/products` | 3 | 2.197 | 8,62 | 14 |

Catatan: scatter-gather melambat saat shard bertambah karena tiap permintaan harus menunggu semua shard dan menggabung hasilnya. Penambahan shard belum menaikkan throughput karena semua node berbagi sumber daya satu PC dan datanya hanya 100 baris. Setiap skenario dijalankan sekali. Analisis lengkap ada di laporan.

## Struktur proyek

```
tixflash/
  docker-compose.yml   # 3 shard PostgreSQL (max_prepared_transactions=20)
  init.sql             # skema tabel, dijalankan di tiap shard
  server.js            # router, scatter-gather, koordinator 2PC, recovery
  seed.js              # 5 tiket + 100 customer
  public/index.html    # dashboard
  package.json
  coord.log            # dibuat otomatis (log keputusan 2PC), jangan di-commit
```

## Pemecahan masalah

| Masalah | Solusi |
|---|---|
| `npm install` ditolak PowerShell | Gunakan `npm.cmd install`, atau `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` |
| `EADDRINUSE` (port 3000 terpakai) | Set `PORT` ke port lain, lalu sesuaikan `BASE` untuk `seed.js` |
| `ECONNREFUSED` ke port 5433-5435 | Kontainer belum siap; tunggu 10 detik dan cek `docker compose ps` |
| `prepared transactions are disabled` | `docker compose up -d --force-recreate` |
| Tabel tidak ditemukan | `docker compose down -v` lalu `docker compose up -d` (skrip init hanya jalan pada volume baru) |
| Permintaan menggantung tanpa respons | Ada transaksi prepared menggantung; jalankan `POST /recover` |

## Referensi

- Özsu, M. T. dan Valduriez, P. *Principles of Distributed Database Systems*, Springer.
- Kleppmann, M. *Designing Data-Intensive Applications*, O'Reilly.
- Dokumentasi PostgreSQL: `PREPARE TRANSACTION`, `COMMIT PREPARED`, `ROLLBACK PREPARED`, `pg_prepared_xacts`.

## Pembuat

[ISI NAMA LENGKAP] ([ISI NIM]) - [ISI PRODI / KELAS]
