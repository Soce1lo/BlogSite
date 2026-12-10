-- Empty local tables read by the pinned upstream adapters.
-- These contain no users, API keys, shares, systems, or media.
CREATE TABLE x_users (id TEXT, base_path TEXT, role INTEGER, disabled INTEGER, permission INTEGER);
CREATE TABLE x_storages (mount_path TEXT, driver TEXT, addition TEXT, disabled INTEGER);
CREATE TABLE x_meta (path TEXT, header TEXT, readme TEXT);
CREATE TABLE x_setting_items (key TEXT, value TEXT);
CREATE TABLE x_sharing_dbs (
  id TEXT, creator_id TEXT, files_raw TEXT, expires TEXT, pwd TEXT,
  accessed INTEGER, max_accessed INTEGER, remark TEXT, disabled INTEGER,
  header TEXT, readme TEXT
);

CREATE TABLE _collections (id TEXT, name TEXT, options TEXT);
CREATE TABLE users (id TEXT, tokenKey TEXT, created TEXT);
CREATE TABLE systems (id TEXT, name TEXT, status TEXT, info TEXT, updated TEXT);
CREATE TABLE containers (name TEXT, status TEXT, health INTEGER, updated TEXT, system TEXT);

CREATE TABLE ApiKeys (AccessToken TEXT, DateCreated TEXT);
CREATE TABLE BaseItems (
  Id TEXT, Path TEXT, Type TEXT, Name TEXT, SeriesName TEXT, IndexNumber INTEGER,
  ParentIndexNumber INTEGER, SeriesId TEXT, SeasonId TEXT, Data TEXT
);
