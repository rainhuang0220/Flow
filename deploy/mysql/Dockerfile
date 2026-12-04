# MySQL 8.4 LTS with the Flow schema. The root password and the database name
# come from the environment at run time; nothing secret is baked in here.
FROM mysql:8.4

# The canonical schema in sql/flow_capstone.sql names flow_capstone. The
# deployment database is created and selected by MYSQL_DATABASE, so the two
# database-level statements are stripped at build time instead of keeping a
# second copy of the schema in sync by hand.
COPY sql/flow_capstone.sql /schema/flow_capstone.sql
RUN { \
      echo "-- Flow schema, derived from sql/flow_capstone.sql when the image was built."; \
      echo "-- The database is created by MYSQL_DATABASE and selected by the entrypoint."; \
      sed -e '/^CREATE DATABASE/,/;/d' -e '/^USE /d' /schema/flow_capstone.sql; \
    } > /docker-entrypoint-initdb.d/01-flow-schema.sql \
 && grep -q '^CREATE TABLE IF NOT EXISTS `user`' /docker-entrypoint-initdb.d/01-flow-schema.sql \
 && grep -q '^CREATE TABLE IF NOT EXISTS `media_revoke`' /docker-entrypoint-initdb.d/01-flow-schema.sql \
 && ! grep -q -e 'CREATE DATABASE' -e '^USE ' /docker-entrypoint-initdb.d/01-flow-schema.sql
