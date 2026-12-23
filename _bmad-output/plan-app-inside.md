# Read the database and the log of the tested application

Goal: the agents check what was really saved and what the application logged, not only what it answered.

- Sources › Test environment API: address of the database (PostgreSQL, MySQL/MariaDB, SQLite), its password, and the application log (a file, a folder, or `docker:<container>`). Empty = off.
- No new dependency: small clients for the two wire protocols, SQLite from Node.
- Read only, enforced by the database (read-only transaction / read-only open), one statement, a time limit, 50 rows. Functions that reach outside the data are refused.
- Passwords, tokens and card numbers never reach the model: the value is replaced by its kind and length ("bcrypt hash, 60 characters"), which still shows a password kept as plain text. The same for the log.
- Tools of the `qa` server (data_read_tables, data_query, logs_read) with the same call numbers as API calls: citations, evidence, the audit of the report and the retest work for them.
- Every API call says what errors the application logged while it ran. After a run and after a Quick test the errors logged meanwhile are listed without a model.
- Flawtrace Cloud: databases on public addresses only; no files, no Docker, no SQLite.
- Not for Pentest: it tests from the outside.
