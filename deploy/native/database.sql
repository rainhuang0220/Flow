-- The database and the account of one Flow deployment, run once by a MySQL
-- administrator. It creates two things and touches no other database. On a
-- host that a panel manages, the same two things made in the panel are
-- equivalent: database flow_public, user flow_public, local access, utf8mb4, and the
-- privileges of the GRANT below.
--
--   mysql --protocol=socket -uroot -p < deploy/native/database.sql
--
-- Replace the placeholder before running this, on the host, with the password
-- in /etc/flow-public/db-password (48 random hex characters: openssl rand
-- -hex 24). Paste it into the file in an editor: a password on a command line
-- reaches a shell history and a process list.
--
-- The privileges are what the service uses: its rows (SELECT, INSERT, UPDATE,
-- DELETE), the import of the schema and what SchemaPatch adds at startup
-- (CREATE, ALTER), and INDEX and REFERENCES for the indexes and the foreign
-- keys: the schema has six foreign keys, and without REFERENCES its import
-- stops at the second table (ERROR 1142; seen on a scratch database,
-- docs/deployment-evidence/2026-12-06-public/grants.txt, not on MySQL 5.7).
-- A statement refused for a missing grant is an error in the service's log.
-- DDL stays with the application account because the patch runs on every
-- start, by design.
--
-- A panel that gives all privileges on the database gives these eight and
-- more. To leave the list above, after the panel is done, the administrator
-- runs:
--
--   REVOKE ALL PRIVILEGES ON flow_public.* FROM 'flow_public'@'localhost';
--   GRANT SELECT, INSERT, UPDATE, DELETE, ALTER, CREATE, INDEX, REFERENCES
--       ON flow_public.* TO 'flow_public'@'localhost';
--
-- The account is 'localhost' only, so nothing connects to it through the
-- public address of this host, where MySQL 3306 answers. It works for the
-- service, which connects over TCP to 127.0.0.1, as long as MySQL resolves
-- names (skip-name-resolve is off): it reports CURRENT_USER() as
-- 'flow_public'@'localhost'. With skip-name-resolve on, create the account as
-- 'flow_public'@'127.0.0.1' instead.
--
-- Then import the schema of the release with this account, which proves the
-- grants at the same time:
--
--   mysql --protocol=TCP -h127.0.0.1 -uflow_public -p flow_public \
--       < /opt/flow-public/current/schema.sql

CREATE DATABASE flow_public CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER 'flow_public'@'localhost' IDENTIFIED BY '<48 random hex characters>';

GRANT SELECT, INSERT, UPDATE, DELETE, ALTER, CREATE, INDEX, REFERENCES ON flow_public.* TO 'flow_public'@'localhost';
