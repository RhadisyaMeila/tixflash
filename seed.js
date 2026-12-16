const b = process.env.BASE || 'http://localhost:3000', post = (u, d) => fetch(b + u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
(async () => {
  const ev = [['Konser Langit Senja - Reguler', 350000, 'GBK Jakarta'], ['Konser Langit Senja - VIP', 1500000, 'GBK Jakarta'],
    ['Festival Nada Pantai', 450000, 'Ancol'], ['Malam Akustik Bandung', 275000, 'Sabuga'], ['Pesta Elektronik Bali', 900000, 'Canggu']];
  for (const [i, [name, price, venue]] of ev.entries()) { const r = await post('/products', { id: i + 1, name, price, venue }); if (!r.ok) console.log('produk', i + 1, await r.text()); }
  for (let i = 1; i <= 100; i++) { const r = await post('/customers', { id: i, name: `User${i}`, region: i % 2 ? 'Jawa' : 'Sumatera' }); if (!r.ok) console.log(i, await r.text()); }
  console.log('selesai: 5 tiket (direplikasi) + 100 customer (di-shard)');
})();
