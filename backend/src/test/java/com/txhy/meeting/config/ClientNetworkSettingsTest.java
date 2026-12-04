package com.txhy.meeting.config;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class ClientNetworkSettingsTest {
    private static final String SECRET = "test-turn-secret-do-not-use-0123456789";

    @Test
    void stunOnlyWhenTurnIsUnset() {
        ClientNetworkSettings settings = new ClientNetworkSettings(
                "", "stun:stun.l.google.com:19302", "", "", 7200);
        assertEquals("", settings.publicConfig().getPublicBaseUrl());
        assertTrue(settings.publicConfig().isSecureContextRequired());
        assertFalse(settings.iceFor(7).isTurnEnabled());
        assertEquals(1, settings.iceFor(7).getIceServers().size());
        assertEquals(null, settings.iceFor(7).getIceServers().get(0).getCredential());
    }

    @Test
    void rejectsHalfConfiguredTurnAndUserInfo() {
        assertThrows(IllegalStateException.class, () -> new ClientNetworkSettings(
                "", "stun:stun.l.google.com:19302", "turn:turn.example:3478", "", 7200));
        assertThrows(IllegalStateException.class, () -> new ClientNetworkSettings(
                "https://user:secret@flow.example", "stun:stun.l.google.com:19302", "", "", 7200));
        assertThrows(IllegalStateException.class, () -> new ClientNetworkSettings(
                "https://flow.example/app", "stun:stun.l.google.com:19302", "", "", 7200));
    }

    @Test
    void stripsATrailingSlashFromThePublicOrigin() {
        ClientNetworkSettings settings = new ClientNetworkSettings(
                "https://Flow.Example:8443/", "stun:stun.l.google.com:19302",
                "turn:turn.example:3478", SECRET, 7200);
        assertEquals("https://flow.example:8443", settings.publicConfig().getPublicBaseUrl());
        assertTrue(settings.iceFor(3).isTurnEnabled());
        assertTrue(settings.iceFor(3).getIceServers().get(1).getUsername().endsWith(":3"));
    }
}
