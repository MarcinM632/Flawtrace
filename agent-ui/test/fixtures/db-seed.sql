-- The tables of test/db-servers.test.js; the same text for PostgreSQL, MySQL and MariaDB.
DROP TABLE IF EXISTS ft_orders;
DROP TABLE IF EXISTS ft_users;
CREATE TABLE ft_users (id INT PRIMARY KEY, email VARCHAR(80), password VARCHAR(80), born DATE);
INSERT INTO ft_users VALUES (1,'ann@example.com','$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234','1990-02-03'),(2,'bob@example.com','hunter22',NULL);
CREATE TABLE ft_orders (id BIGINT PRIMARY KEY, user_id INT, total DECIMAL(10,2), doc JSON, note TEXT);
INSERT INTO ft_orders VALUES (13,1,10.10,'{"qty": 2, "apiKey": "zzz"}','zażółć'),(9007199254740993,2,0.50,NULL,NULL);
