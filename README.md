# TixFlash: tiket konser flash sale di atas database terdistribusi
Express (router + scatter-gather + koordinator 2PC) di depan 3 shard PostgreSQL.

| Data | Strategi | Alasan |
|---|---|---|
| customers, accounts, orders | Hash sharding MD5(customer_id) mod N, co-located | Besar, tumbuh cepat, JOIN customer-akun-order tetap lokal |
| products (tiket) | Replikasi penuh, tulis via 2PC | Kecil, sering dibaca dan di-JOIN |
| transfer saldo | 2PC | Butuh atomisitas lintas shard |

## Menjalankan
```bash
npm install
docker compose up -d          # 3 shard: port 5433-5435
node server.js                # http://localhost:3000
node seed.js                  # 5 tiket + 100 customer
```
Jumlah shard: `SHARD_COUNT=1|2|3 node server.js` (reset data tiap ganti jumlah: `docker compose down -v && docker compose up -d`, tunggu 5 detik, jalankan server, lalu `node seed.js`).

## Simulasi kegagalan
- Shard mati: `docker compose stop shard2` (nyalakan: `docker compose start shard2`)
- Koordinator crash: `AUTO_RECOVER=0 COMMIT_DELAY=15000 node server.js`, kirim transfer lintas shard, matikan server dalam 15 detik, lalu cek `SELECT gid FROM pg_prepared_xacts;` di tiap shard. Pulihkan dengan `curl -X POST localhost:3000/recover` atau jalankan server tanpa `AUTO_RECOVER=0`.

## Benchmark
```bash
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```
