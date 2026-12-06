package com.txhy.meeting.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.Arrays;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Adds columns introduced after the first capstone schema.
 * Runs only against the datasource this process was given, and only when that
 * database is named in flow.schema.catalogs (the capstone databases by default).
 * It does not open another database.
 */
@Component
@Order(0)
public class SchemaPatch implements ApplicationRunner {
    public static final String DEFAULT_CATALOGS = "flow_capstone,flow_capstone_test";

    private final JdbcTemplate jdbc;
    private final Set<String> catalogs;

    public SchemaPatch(JdbcTemplate jdbc,
            @Value("${flow.schema.catalogs:" + DEFAULT_CATALOGS + "}") String catalogs) {
        this.jdbc = jdbc;
        this.catalogs = Arrays.stream(catalogs.split(","))
                .map(String::trim)
                .filter(name -> !name.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
    }

    @Override
    public void run(ApplicationArguments args) {
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!catalogs.contains(catalog)) {
            throw new IllegalStateException("refusing to patch schema in " + catalog);
        }
        addColumn("meeting_room", "admit_seq",
                "ALTER TABLE meeting_room ADD COLUMN admit_seq BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "meeting_mode",
                "ALTER TABLE meeting_room ADD COLUMN meeting_mode VARCHAR(16) NOT NULL DEFAULT 'open'");
        addColumn("meeting_room", "mode_gen",
                "ALTER TABLE meeting_room ADD COLUMN mode_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "floor_pid",
                "ALTER TABLE meeting_room ADD COLUMN floor_pid BIGINT DEFAULT NULL");
        addColumn("meeting_room", "floor_gen",
                "ALTER TABLE meeting_room ADD COLUMN floor_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_room", "screen_pid",
                "ALTER TABLE meeting_room ADD COLUMN screen_pid BIGINT DEFAULT NULL");
        addColumn("meeting_room", "screen_gen",
                "ALTER TABLE meeting_room ADD COLUMN screen_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_participant", "conn_gen",
                "ALTER TABLE meeting_participant ADD COLUMN conn_gen BIGINT NOT NULL DEFAULT 0");
        addColumn("meeting_participant", "hand_raised_at",
                "ALTER TABLE meeting_participant ADD COLUMN hand_raised_at DATETIME DEFAULT NULL");
        addColumn("meeting_participant", "screen_requested_at",
                "ALTER TABLE meeting_participant ADD COLUMN screen_requested_at DATETIME DEFAULT NULL");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS media_revoke (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    room_code VARCHAR(32) NOT NULL,
                    participant_id BIGINT DEFAULT NULL,
                    conn_gen BIGINT DEFAULT NULL,
                    attempts INT NOT NULL DEFAULT 0,
                    done_at DATETIME DEFAULT NULL,
                    failed_at DATETIME DEFAULT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
        addColumn("media_revoke", "failed_at",
                "ALTER TABLE media_revoke ADD COLUMN failed_at DATETIME DEFAULT NULL");
        jdbc.execute("""
                CREATE TABLE IF NOT EXISTS media_grant (
                    id BIGINT PRIMARY KEY AUTO_INCREMENT,
                    room_code VARCHAR(32) NOT NULL,
                    meeting_mode VARCHAR(16) NOT NULL,
                    floor_pid BIGINT DEFAULT NULL,
                    floor_gen BIGINT NOT NULL,
                    screen_pid BIGINT DEFAULT NULL,
                    screen_gen BIGINT NOT NULL,
                    attempts INT NOT NULL DEFAULT 0,
                    done_at DATETIME DEFAULT NULL,
                    failed_at DATETIME DEFAULT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
                """);
    }

    private void addColumn(String table, String column, String ddl) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?
                """, Integer.class, table, column);
        if (count == null || count == 0) {
            jdbc.execute(ddl);
        }
    }
}
