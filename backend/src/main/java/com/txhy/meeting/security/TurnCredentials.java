package com.txhy.meeting.security;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;

/**
 * Coturn REST credentials. The username is {@code expiryUnix:userId}.
 * The password is base64(HMAC-SHA1(secret, username)). Coturn checks the
 * expiry embedded in the username when {@code use-auth-secret} is on.
 */
public final class TurnCredentials {
    private TurnCredentials() {
    }

    public record Minted(String username, String credential, long ttlSeconds) {
    }

    public static Minted mint(String secret, long userId, Instant now, Duration ttl) {
        long expiry = now.getEpochSecond() + ttl.getSeconds();
        String username = expiry + ":" + userId;
        return new Minted(username, credentialFor(secret, username), ttl.getSeconds());
    }

    public static String credentialFor(String secret, String username) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA1"));
            return Base64.getEncoder().encodeToString(mac.doFinal(username.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("TURN credential could not be minted");
        }
    }
}
