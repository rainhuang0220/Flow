# Interface change requests

A session appends a request here when it needs a contract change. It does not edit the other session's files.

## 2026-12-04 — deployment and CI — `SchemaPatch` learns the database name from configuration (applied, please review)

Need:
a self-hosted deployment has its own database, `flow_deploy`, on its own MySQL (compose project `flow-deploy`). `SchemaPatch` refused every database other than `flow_capstone` and `flow_capstone_test`, so Spring threw `refusing to patch schema in flow_deploy` and the container never became healthy.

Why the current contract is not enough:
the two names were hard-coded. There was no way to name another database without editing the source.

Files that would change:
- `backend/src/main/java/com/txhy/meeting/service/SchemaPatch.java`: reads `flow.schema.catalogs` (environment `FLOW_SCHEMA_CATALOGS`, comma separated). The default is the two capstone names, so local development and the existing tests behave as before. The guard is unchanged: a database not on the list is still refused.
- `backend/src/test/java/com/txhy/meeting/service/SchemaPatchTest.java` (new): the default refuses `flow_deploy` and patches both capstone names; a configured list is honoured, with surrounding spaces, and still refuses other names.

The change is applied on branch `feat/deployment-ci`; `deploy/docker-compose.yml` sets `FLOW_SCHEMA_CATALOGS=flow_deploy`. Nothing in the business rules, `sql/init.sql` or `txhy_meeting` changes. To merge: take the two files, or re-implement the property under a name you prefer and change the variable in `deploy/docker-compose.yml` to match.

```
## YYYY-MM-DD — author — title
Need:
Why the current contract is not enough:
Files that would change:
```
