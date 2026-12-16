const express = require('express'), { Pool } = require('pg'), crypto = require('crypto'), fs = require('fs');
const N = Number(process.env.SHARD_COUNT || 3), DELAY = Number(process.env.COMMIT_DELAY || 0);
const shards = Array.from({ length: N }, (_, i) => {
  const p = new Pool({ host: 'localhost', port: 5433 + i, user: 'postgres', password: 'secret',
    database: 'shop', connectionTimeoutMillis: 2000, max: 20 });
  p.on('error', () => {}); return p;               // cegah crash saat node mati
});
// Shard router: hash MD5(id) mod N
const pick = id => parseInt(crypto.createHash('md5').update(String(id)).digest('hex').slice(0, 8), 16) % N;
const app = express(); app.use(express.json()); app.use(express.static('public'));
const h = f => (q, s) => f(q, s).catch(e => s.status(e.code === 'NF' ? 404 : 500).json({ error: e.message || 'Shard tidak terjangkau', log: e.log }));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Koordinator 2PC (log keputusan di coord.log) ----------
async function twoPC(idxs, work) {
  const id = crypto.randomBytes(4).toString('hex'), log = [], cl = [], prepared = [];
  const gid = i => `tf_${id}_${i}`; let decided = false;
  try {
    for (const i of idxs) { const c = await shards[i].connect(); cl.push([i, c]); await c.query('BEGIN'); }
    await Promise.all(cl.map(([i, c]) => work(c, i)));
    for (const [i, c] of cl) { await c.query(`PREPARE TRANSACTION '${gid(i)}'`); prepared.push(i); log.push(`PREPARE  shard${i + 1} -> YES`); }
    fs.appendFileSync('coord.log', `${id} COMMIT\n`); decided = true; log.push('KOORDINATOR -> COMMIT (dicatat di log)');
    if (DELAY) await sleep(DELAY);
    for (const [i, c] of cl) { await c.query(`COMMIT PREPARED '${gid(i)}'`); log.push(`COMMIT   shard${i + 1} OK`); }
    return log;
  } catch (e) {
    if (!e.message) e.message = 'Shard tidak terjangkau';
    if (!decided) for (const [i, c] of cl) {
      try { prepared.includes(i) ? await c.query(`ROLLBACK PREPARED '${gid(i)}'`) : await c.query('ROLLBACK'); log.push(`ABORT    shard${i + 1}`); } catch {}
    }
    e.log = [...log, `GAGAL: ${e.message}`]; throw e;
  } finally { cl.forEach(([, c]) => c.release()); }
}
// Recovery: selesaikan transaksi prepared yang menggantung berdasarkan coord.log
async function recover() {
  const done = fs.existsSync('coord.log') ? fs.readFileSync('coord.log', 'utf8') : '', out = [];
  for (const [i, db] of shards.entries()) try {
    const { rows } = await db.query("SELECT gid FROM pg_prepared_xacts WHERE gid LIKE 'tf\\_%'");
    for (const { gid } of rows) {
      const cmt = done.includes(gid.split('_')[1] + ' COMMIT');
      await db.query(`${cmt ? 'COMMIT' : 'ROLLBACK'} PREPARED '${gid}'`); out.push(`shard${i + 1} ${gid} -> ${cmt ? 'COMMIT' : 'ROLLBACK'}`);
    }
  } catch { out.push(`shard${i + 1} tidak terjangkau`); }
  return out;
}
app.post('/recover', h(async (q, s) => s.json({ recovered: await recover() })));

// ---------- Customers (sharded) ----------
app.post('/customers', h(async (q, s) => {
  const { id, name, region, balance = 5000000 } = q.body, i = pick(id), c = await shards[i].connect();
  try {
    await c.query('BEGIN');
    await c.query('INSERT INTO customers VALUES($1,$2,$3)', [id, name, region]);
    await c.query('INSERT INTO accounts VALUES($1,$2)', [id, balance]); await c.query('COMMIT');
    s.json({ shard: i + 1, id });
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));
const SEL = 'SELECT c.*, a.balance FROM customers c JOIN accounts a ON a.customer_id=c.id';
app.get('/customers/:id', h(async (q, s) => {                       // query SATU shard
  const i = pick(q.params.id), r = await shards[i].query(SEL + ' WHERE c.id=$1', [q.params.id]);
  if (!r.rows[0]) throw Object.assign(new Error('Customer tidak ditemukan'), { code: 'NF' });
  s.json({ shard: i + 1, ...r.rows[0] });
}));
app.get('/customers', h(async (q, s) => {                           // SCATTER-GATHER (parsial jika ada shard mati = AP)
  const rs = await Promise.allSettled(shards.map(db => db.query(SEL + ' ORDER BY c.id LIMIT 200')));
  const rows = rs.flatMap((r, i) => r.status === 'fulfilled' ? r.value.rows.map(x => ({ shard: i + 1, ...x })) : []);
  s.json({ count: rows.length, down: rs.flatMap((r, i) => r.status === 'rejected' ? [i + 1] : []), rows: rows.sort((a, b) => a.id - b.id) });
}));
app.get('/total-balance', h(async (q, s) => {                       // AGREGASI lintas shard (map -> reduce)
  const rs = await Promise.allSettled(shards.map(db => db.query('SELECT COALESCE(SUM(balance),0) s FROM accounts')));
  const per = rs.map(r => r.status === 'fulfilled' ? Number(r.value.rows[0].s) : null);
  s.json({ total: per.reduce((a, b) => a + (b || 0), 0), per_shard: per, partial: per.includes(null) });
}));
app.get('/stats', h(async (q, s) => s.json(await Promise.all(shards.map(async (db, i) => {
  try { const r = await db.query('SELECT (SELECT count(*) FROM customers) c,(SELECT count(*) FROM orders) o,(SELECT count(*) FROM products) p');
    return { shard: i + 1, up: true, customers: +r.rows[0].c, orders: +r.rows[0].o, products: +r.rows[0].p };
  } catch { return { shard: i + 1, up: false }; } })))));

// ---------- Products (replikasi penuh) ----------
app.get('/products', h(async (q, s) => {                            // baca dari replika acak + failover (AP)
  for (const i of [...shards.keys()].sort(() => Math.random() - .5))
    try { return s.json((await shards[i].query('SELECT * FROM products ORDER BY id')).rows); } catch {}
  throw new Error('Semua replika tidak tersedia');
}));
app.post('/products', h(async (q, s) => {                           // tulis ke SEMUA shard secara atomik (2PC, CP)
  const { id, name, price, venue = '' } = q.body;
  s.json({ log: await twoPC([...shards.keys()], c => c.query('INSERT INTO products VALUES($1,$2,$3,$4)', [id, name, price, venue])) });
}));

// ---------- Transaksi ----------
app.post('/transfer', h(async (q, s) => {                           // 2PC lintas shard
  const { from, to, amount } = q.body, a = pick(from), b = pick(to);
  const mv = async (c, sql, id) => { if (!(await c.query(sql, [amount, id])).rowCount) throw new Error(`Akun ${id} tidak ada`); };
  const log = await twoPC([...new Set([a, b])], async (c, i) => {
    if (i === a) await mv(c, 'UPDATE accounts SET balance=balance-$1 WHERE customer_id=$2', from);
    if (i === b) await mv(c, 'UPDATE accounts SET balance=balance+$1 WHERE customer_id=$2', to);
  });
  s.json({ from_shard: a + 1, to_shard: b + 1, log });
}));
app.post('/buy', h(async (q, s) => {                                // beli tiket: JOIN lokal ke products (tanpa lalu lintas jaringan)
  const { customer_id: cid, product_id: pid, qty = 1 } = q.body, i = pick(cid), c = await shards[i].connect();
  try {
    await c.query('BEGIN');
    const p = await c.query('SELECT price FROM products WHERE id=$1', [pid]);
    if (!p.rows[0]) throw new Error('Tiket tidak ada');
    const total = Number(p.rows[0].price) * qty;
    await c.query('UPDATE accounts SET balance=balance-$1 WHERE customer_id=$2', [total, cid]);
    const o = await c.query('INSERT INTO orders(customer_id,product_id,qty) VALUES($1,$2,$3) RETURNING id', [cid, pid, qty]);
    await c.query('COMMIT'); s.json({ shard: i + 1, order: o.rows[0].id, total });
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}));

if (process.env.AUTO_RECOVER !== '0') recover().then(r => r.length && console.log('Recovery:', r));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`TixFlash: http://localhost:${PORT}  (${N} shard)`));