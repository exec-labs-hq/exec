//! Bounded read-only SQL projection for OpenCode usage rows.

pub(super) const PROJECTION_QUERY: &str = "WITH candidates AS ( \
    SELECT CASE WHEN length(CAST(s.directory AS BLOB)) BETWEEN 1 AND ?1 THEN s.directory END AS directory, \
           CASE WHEN length(CAST(p.session_id AS BLOB)) BETWEEN 1 AND ?2 THEN p.session_id END AS session_id, \
           p.time_created, \
           CASE WHEN length(CAST(p.data AS BLOB)) BETWEEN 2 AND ?3 AND json_valid(p.data) THEN p.data END AS data, \
           CASE WHEN length(CAST(p.data AS BLOB)) BETWEEN 2 AND ?3 AND json_valid(p.data) THEN 1 ELSE 0 END AS data_valid \
    FROM part AS p LEFT JOIN session AS s ON s.id=p.session_id \
    WHERE p.time_created >= ?5 \
    ORDER BY p.time_created DESC LIMIT ?6 \
) \
SELECT directory, session_id, time_created, data_valid, \
  CASE WHEN data_valid = 1 THEN CASE WHEN json_type(data, '$.tokens') IS NULL THEN 0 \
       WHEN json_type(data, '$.tokens') = 'object' THEN 1 ELSE 2 END ELSE 0 END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens') = 'object' THEN CASE WHEN \
    (json_type(data, '$.tokens.input') IS NULL OR json_type(data, '$.tokens.input') = 'null' OR (json_type(data, '$.tokens.input') = 'integer' AND json_extract(data, '$.tokens.input') >= 0)) AND \
    (json_type(data, '$.tokens.output') IS NULL OR json_type(data, '$.tokens.output') = 'null' OR (json_type(data, '$.tokens.output') = 'integer' AND json_extract(data, '$.tokens.output') >= 0)) AND \
    (json_type(data, '$.tokens.total') IS NULL OR json_type(data, '$.tokens.total') = 'null' OR (json_type(data, '$.tokens.total') = 'integer' AND json_extract(data, '$.tokens.total') >= 0)) AND \
    (json_type(data, '$.tokens.reasoning') IS NULL OR json_type(data, '$.tokens.reasoning') = 'null' OR (json_type(data, '$.tokens.reasoning') = 'integer' AND json_extract(data, '$.tokens.reasoning') >= 0)) AND \
    (json_type(data, '$.tokens.cache') IS NULL OR json_type(data, '$.tokens.cache') IN ('null', 'object')) AND \
    (json_type(data, '$.tokens.cache.read') IS NULL OR json_type(data, '$.tokens.cache.read') = 'null' OR (json_type(data, '$.tokens.cache.read') = 'integer' AND json_extract(data, '$.tokens.cache.read') >= 0)) AND \
    (json_type(data, '$.tokens.cache.write') IS NULL OR json_type(data, '$.tokens.cache.write') = 'null' OR (json_type(data, '$.tokens.cache.write') = 'integer' AND json_extract(data, '$.tokens.cache.write') >= 0)) AND \
    (json_type(data, '$.cost') IS NULL OR json_type(data, '$.cost') IN ('null', 'integer', 'real')) \
    THEN 1 ELSE 0 END ELSE 1 END, \
  CASE WHEN data_valid = 1 THEN CASE \
    WHEN json_type(data, '$.model') = 'text' AND length(CAST(json_extract(data, '$.model') AS BLOB)) <= ?4 THEN json_extract(data, '$.model') \
    WHEN json_type(data, '$.modelID') = 'text' AND length(CAST(json_extract(data, '$.modelID') AS BLOB)) <= ?4 THEN json_extract(data, '$.modelID') END END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens.input') = 'integer' THEN json_extract(data, '$.tokens.input') END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens.output') = 'integer' THEN json_extract(data, '$.tokens.output') END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens.cache.read') = 'integer' THEN json_extract(data, '$.tokens.cache.read') END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens.cache.write') = 'integer' THEN json_extract(data, '$.tokens.cache.write') END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens.reasoning') = 'integer' THEN json_extract(data, '$.tokens.reasoning') END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.tokens.total') = 'integer' THEN json_extract(data, '$.tokens.total') END, \
  CASE WHEN data_valid = 1 AND json_type(data, '$.cost') IN ('integer', 'real') THEN json_extract(data, '$.cost') END \
FROM candidates ORDER BY time_created ASC";
