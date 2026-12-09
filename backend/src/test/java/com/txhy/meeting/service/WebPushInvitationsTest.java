package com.txhy.meeting.service;

import nl.martijndwars.webpush.Notification;
import nl.martijndwars.webpush.Utils;
import org.bouncycastle.jce.interfaces.ECPublicKey;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.junit.jupiter.api.Test;

import java.net.URI;
import java.security.KeyPairGenerator;
import java.security.Security;
import java.security.interfaces.ECPrivateKey;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.Base64;
import static org.junit.jupiter.api.Assertions.*;

class WebPushInvitationsTest {
    @Test
    void onlyBrowserPushProvidersCanBeContacted() {
        for (String host : new String[] {"fcm.googleapis.com", "updates.push.services.mozilla.com",
                "web.push.apple.com", "example.notify.windows.com"}) {
            assertEquals(host, WebPushInvitations.providerEndpoint("https://" + host + "/subscription").getHost());
        }
        for (String endpoint : new String[] {"http://fcm.googleapis.com/wp/id",
                "https://127.0.0.1/latest", "https://fcm.googleapis.com.example.net/subscription",
                "https://fcm.googleapis.com@127.0.0.1/data", "https://web.push.apple.com:444/subscription",
                "https://web.push.apple.com/subscription#fragment"}) {
            assertThrows(IllegalArgumentException.class, () -> WebPushInvitations.providerEndpoint(endpoint));
        }
    }

    @Test
    void buildsEncryptedVapidRequestWithShortTtl() throws Exception {
        Security.addProvider(new BouncyCastleProvider());
        var gen = KeyPairGenerator.getInstance("EC", "BC");
        gen.initialize(new ECGenParameterSpec("secp256r1"));
        var vapid = gen.generateKeyPair();
        var browser = gen.generateKeyPair();
        var base64 = Base64.getUrlEncoder().withoutPadding();
        String pub = base64.encodeToString(Utils.encode((ECPublicKey) vapid.getPublic()));
        byte[] scalar = ((ECPrivateKey) vapid.getPrivate()).getS().toByteArray();
        byte[] secret = new byte[32];
        int length = Math.min(secret.length, scalar.length);
        System.arraycopy(scalar, scalar.length - length, secret, secret.length - length, length);
        var encoder = new WebPushInvitations.Encoder(pub, base64.encodeToString(secret), "mailto:test@example.org");
        byte[] payload = "{\"type\":\"meeting_invite\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        var notification = new Notification("https://web.push.apple.com/fixture",
                browser.getPublic(), new byte[16], payload, 120);
        var request = encoder.encode(notification);
        assertEquals("web.push.apple.com", URI.create(request.getUrl()).getHost());
        assertEquals("120", request.getHeaders().get("TTL"));
        assertEquals("aes128gcm", request.getHeaders().get("Content-Encoding"));
        assertTrue(request.getHeaders().get("Authorization").startsWith("vapid t="));
        assertTrue(request.getHeaders().get("Authorization").endsWith(", k=" + pub));
        assertTrue(request.getBody().length > payload.length);
        assertFalse(Arrays.equals(payload, request.getBody()));
    }
}
