package com.txhy.meeting.security;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

class TurnCredentialsTest {
    private static final String SECRET = "test-turn-secret-do-not-use-0123456789";

    @Test
    void matchesCoturnRestVector() {
        TurnCredentials.Minted minted = TurnCredentials.mint(
                SECRET, 7, Instant.ofEpochSecond(1_700_000_000L - 7200), Duration.ofSeconds(7200));
        assertEquals("1700000000:7", minted.username());
        assertEquals("8nk3FTmaTqZkZ0Qcld6/dmSlrlY=", minted.credential());
        assertEquals(7200, minted.ttlSeconds());
        assertFalse(minted.credential().contains(SECRET));
    }
}
