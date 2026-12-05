package com.txhy.meeting.security;

import org.junit.jupiter.api.Test;

import java.time.Duration;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Plain JUnit. These do not touch MySQL. */
class AdmissionAndLimitTest {
    private static final String SECRET = "test-admission-secret-do-not-use-0123456789";
    private static final String VECTOR =
            "v1.eyJleHAiOjE4OTM0NTYwMDAsImp0aSI6IjAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIiwibmFtZSI6IkFkYSIsInBpZCI6Nywicm9vbSI6IjEyMzQ1Njc4OSIsInVpZCI6M30.2Me7McMhuOHr1caNkS7LvsmPMEsUQO2veBjwi4-SEz4";

    @Test
    void ticketVectorMatchesGo() {
        AdmissionTokens.Claims claims = new AdmissionTokens.Claims();
        claims.exp = 1893456000L;
        claims.jti = "0123456789abcdef0123456789abcdef";
        claims.name = "Ada";
        claims.pid = 7;
        claims.room = "123456789";
        claims.uid = 3;
        assertEquals(VECTOR, AdmissionTokens.sign(SECRET, claims));
        AdmissionTokens.Claims parsed = AdmissionTokens.parse(SECRET, VECTOR);
        assertEquals("123456789", parsed.room);
        assertEquals(7, parsed.pid);
        assertEquals(3, parsed.uid);
    }

    @Test
    void badSignatureRejected() {
        ApiException ex = org.junit.jupiter.api.Assertions.assertThrows(ApiException.class,
                () -> AdmissionTokens.parse(SECRET, VECTOR + "x"));
        assertEquals(401, ex.getStatus());
    }

    @Test
    void rateLimiterStopsAtTheLimit() {
        RateLimiter limiter = new RateLimiter(2, Duration.ofMinutes(1));
        assertTrue(limiter.allow("login:a"));
        assertTrue(limiter.allow("login:a"));
        assertFalse(limiter.allow("login:a"));
        assertTrue(limiter.allow("login:b"));
    }

    @Test
    void productionWindowAllowsTwelveUsersAndDropsExpiredKeys() throws Exception {
        RateLimiter limiter = new RateLimiter(8, Duration.ofMinutes(1));
        for (int user = 1; user <= 12; user++) {
            assertTrue(limiter.allow("join:" + user + ":123456789"), "user " + user);
        }
        for (int n = 0; n < 7; n++) {
            assertTrue(limiter.allow("join:1:123456789"));
        }
        assertFalse(limiter.allow("join:1:123456789"));
        assertTrue(limiter.allow("join:2:123456789"));

        RateLimiter shortWindow = new RateLimiter(2, Duration.ofMillis(40));
        assertTrue(shortWindow.allow("old"));
        Thread.sleep(80);
        assertTrue(shortWindow.allow("new"));
        assertEquals(1, shortWindow.size());
    }

    @Test
    void fullKeySetRejectsNewKeysAndReleasesExpiredOnes() throws Exception {
        RateLimiter limiter = new RateLimiter(5, Duration.ofMillis(40), 2);
        assertTrue(limiter.allow("a"));
        assertTrue(limiter.allow("b"));
        assertFalse(limiter.allow("c"));
        assertTrue(limiter.allow("a"));
        Thread.sleep(80);
        assertTrue(limiter.allow("c"));
        assertEquals(1, limiter.size());
    }

    @Test
    void chineseNicknameRoundTripsByCodePoint() {
        AdmissionTokens.Claims claims = new AdmissionTokens.Claims();
        claims.exp = 1893456000L;
        claims.jti = "0123456789abcdef0123456789abcdef";
        claims.name = "会".repeat(40);
        claims.pid = 7;
        claims.room = "123456789";
        claims.uid = 3;
        String ticket = AdmissionTokens.sign(SECRET, claims);
        assertEquals(claims.name, AdmissionTokens.parse(SECRET, ticket).name);
        claims.name = "会".repeat(101);
        assertThrows(ApiException.class, () -> AdmissionTokens.sign(SECRET, claims));
    }

    @Test
    void logsDropPasswordsTicketsAndJwts() {
        String raw = "password=room-secret token=v1.aaaa.bbbb Authorization: Bearer eyJhbGciOi.payload.sig";
        String cleaned = LogSafety.redact(raw);
        assertFalse(cleaned.contains("room-secret"));
        assertFalse(cleaned.contains("v1.aaaa.bbbb"));
        assertFalse(cleaned.contains("eyJhbGciOi"));
        assertTrue(cleaned.contains("会议室") || cleaned.contains("[redacted]"));
        assertEquals("ApiException: 会议室不存在", LogSafety.redact(new ApiException(404, "会议室不存在")));
    }
}
