package com.txhy.meeting.security;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class ClientAddressTest {
    private final ClientAddress addresses = new ClientAddress("127.0.0.1/32,::1/128,172.16.0.0/12,10.1.1.1/32");

    @Test
    void directClientIgnoresTheForwardedHeader() {
        assertEquals("198.51.100.40", addresses.source("198.51.100.40", "1.2.3.4, 203.0.113.9"));
        assertEquals("198.51.100.40", addresses.source("198.51.100.40", null));
    }

    @Test
    void trustedProxyKeepsTheRightmostUntrustedHop() {
        assertEquals("203.0.113.50", addresses.source("10.1.1.1", "8.8.8.8, 203.0.113.50"));
        assertEquals("203.0.113.50", addresses.source("172.18.0.3", "8.8.8.8, 203.0.113.50"));
        assertEquals("198.51.100.77", addresses.source("10.1.1.1", "8.8.8.8, 198.51.100.77"));
        assertEquals("203.0.113.50", addresses.source("::1", "203.0.113.50"));
    }

    @Test
    void unparseableHeaderFallsBackToThePeer() {
        assertEquals("10.1.1.1", addresses.source("10.1.1.1", "not an address"));
        assertEquals("unknown", addresses.source(" ", null));
    }

    @Test
    void badCidrRefusesToStart() {
        assertThrows(IllegalStateException.class, () -> new ClientAddress("everyone"));
    }
}