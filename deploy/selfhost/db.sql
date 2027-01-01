-- 仅由 PostgreSQL 在新建的数据卷内执行。绝不把服务口令写入镜像或启动日志。
\set ON_ERROR_STOP on
\set app_password `cat /run/pg-private/app`
CREATE ROLE odysseia LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'app_password';
\unset app_password
CREATE DATABASE odysseia_production OWNER odysseia;
REVOKE ALL ON DATABASE odysseia_production FROM PUBLIC;
