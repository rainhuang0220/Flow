package com.txhy.meeting.service;

import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.event.ContextRefreshedEvent;
import org.springframework.jdbc.core.JdbcTemplate;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SchemaPatchTest {

    @Test
    void grantColumnsExistBeforeTheSchedulerCanStart() {
        JdbcTemplate jdbc = upToDateDatabase("flow_capstone_test");
        when(jdbc.queryForObject(anyString(), eq(Integer.class), eq("media_grant"),
                eq("interaction_paused"))).thenReturn(0);
        try (var context = new AnnotationConfigApplicationContext()) {
            context.registerBean(SchemaPatch.class, () -> new SchemaPatch(jdbc, "flow_capstone_test"));
            context.addApplicationListener(event -> {
                if (event instanceof ContextRefreshedEvent) {
                    verify(jdbc).execute(contains("ALTER TABLE media_grant ADD COLUMN interaction_paused"));
                }
            });
            context.refresh();
        }
    }

    @Test
    void defaultCatalogsRefuseADeploymentDatabase() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForObject("SELECT DATABASE()", String.class)).thenReturn("flow_deploy");

        IllegalStateException error = assertThrows(IllegalStateException.class,
                () -> new SchemaPatch(jdbc, SchemaPatch.DEFAULT_CATALOGS).afterSingletonsInstantiated());

        assertTrue(error.getMessage().contains("flow_deploy"));
        verify(jdbc, never()).execute(anyString());
    }

    @Test
    void defaultCatalogsRefuseTheHistoricalDatabase() {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForObject("SELECT DATABASE()", String.class)).thenReturn("txhy_meeting");

        IllegalStateException error = assertThrows(IllegalStateException.class,
                () -> new SchemaPatch(jdbc, SchemaPatch.DEFAULT_CATALOGS).afterSingletonsInstantiated());

        assertTrue(error.getMessage().contains("txhy_meeting"));
        verify(jdbc, never()).execute(anyString());
    }

    @Test
    void defaultCatalogsPatchTheCapstoneDatabases() {
        for (String catalog : SchemaPatch.DEFAULT_CATALOGS.split(",")) {
            JdbcTemplate jdbc = upToDateDatabase(catalog);

            assertDoesNotThrow(() -> new SchemaPatch(jdbc, SchemaPatch.DEFAULT_CATALOGS).afterSingletonsInstantiated());

            verify(jdbc).execute(contains("CREATE TABLE IF NOT EXISTS media_revoke"));
            verify(jdbc).execute(contains("CREATE TABLE IF NOT EXISTS friendship"));
            verify(jdbc).execute(contains("UNIQUE KEY uk_friend_pair"));
            verify(jdbc).execute(contains("UNIQUE KEY uk_invite_active"));
        }
    }

    @Test
    void listedDeploymentDatabaseIsPatchedAndSpacesAreIgnored() {
        JdbcTemplate jdbc = upToDateDatabase("flow_deploy");

        assertDoesNotThrow(() -> new SchemaPatch(jdbc, " flow_capstone_test , flow_deploy ,").afterSingletonsInstantiated());

        verify(jdbc).execute(contains("CREATE TABLE IF NOT EXISTS media_revoke"));
    }

    @Test
    void listedNameStillRefusesEveryOtherDatabase() {
        JdbcTemplate jdbc = upToDateDatabase("flow_capstone");

        assertThrows(IllegalStateException.class,
                () -> new SchemaPatch(jdbc, "flow_deploy").afterSingletonsInstantiated());

        verify(jdbc, never()).execute(anyString());
    }

    private static JdbcTemplate upToDateDatabase(String catalog) {
        JdbcTemplate jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForObject("SELECT DATABASE()", String.class)).thenReturn(catalog);
        when(jdbc.queryForObject(anyString(), eq(Integer.class), anyString(), anyString())).thenReturn(1);
        return jdbc;
    }
}
