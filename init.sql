-- dijalankan di setiap shard
CREATE TABLE customers (id INT PRIMARY KEY, name TEXT NOT NULL, region TEXT);            -- di-shard (hash customer_id)
CREATE TABLE accounts  (customer_id INT PRIMARY KEY, balance NUMERIC NOT NULL CHECK (balance >= 0)); -- di-shard, co-located
CREATE TABLE products  (id INT PRIMARY KEY, name TEXT NOT NULL, price NUMERIC NOT NULL, venue TEXT); -- direplikasi penuh (tiket konser)
CREATE TABLE orders    (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), customer_id INT NOT NULL,
                        product_id INT NOT NULL, qty INT NOT NULL, created_at TIMESTAMPTZ DEFAULT now()); -- ikut shard customer
