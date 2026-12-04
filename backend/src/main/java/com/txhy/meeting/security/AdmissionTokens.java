package com.txhy.meeting.security;

import com.fasterxml.jackson.annotation.JsonPropertyOrder;
import com.fasterxml.jackson.databind.ObjectMapper;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.Base64;

/** v1 HMAC ticket. Signature validity is not room admission; callers must check state. */
public final class AdmissionTokens {
    public static final String PREFIX = "v1.";
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private AdmissionTokens() {
    }

    @JsonPropertyOrder({"exp", "jti", "name", "pid", "room", "uid"})
    public static class Claims {
        public long exp;
        public String jti;
        public String name;
        public long pid;
        public String room;
        public long uid;
    }

    public static String sign(String secret, Claims claims) {
        if (claims == null || !DisplayNames.fits(claims.name)) {
            throw new ApiException(400, "昵称最长 100 个字符");
        }
        try {
            byte[] body = MAPPER.writeValueAsBytes(claims);
            String payload = b64(body);
            String mac = b64(hmac(secret, PREFIX + payload));
            return PREFIX + payload + "." + mac;
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException(500, "无法签发入会凭证");
        }
    }

    public static Claims parse(String secret, String ticket) {
        if (secret == null || secret.isBlank() || ticket == null || !ticket.startsWith(PREFIX)) {
            throw new ApiException(401, "入会凭证无效");
        }
        String rest = ticket.substring(PREFIX.length());
        int dot = rest.indexOf('.');
        if (dot <= 0 || dot == rest.length() - 1) {
            throw new ApiException(401, "入会凭证无效");
        }
        String payloadB64 = rest.substring(0, dot);
        String macB64 = rest.substring(dot + 1);
        byte[] expect;
        byte[] actual;
        try {
            expect = hmac(secret, PREFIX + payloadB64);
            actual = Base64.getUrlDecoder().decode(macB64);
        } catch (Exception e) {
            throw new ApiException(401, "入会凭证无效");
        }
        if (!MessageDigest.isEqual(expect, actual)) {
            throw new ApiException(401, "入会凭证无效");
        }
        Claims claims;
        try {
            claims = MAPPER.readValue(Base64.getUrlDecoder().decode(payloadB64), Claims.class);
        } catch (Exception e) {
            throw new ApiException(401, "入会凭证无效");
        }
        if (claims.jti == null || claims.jti.length() != 32 || claims.room == null || claims.room.isBlank()
                || !DisplayNames.fits(claims.name)
                || claims.exp <= 0 || claims.pid <= 0 || claims.uid <= 0) {
            throw new ApiException(401, "入会凭证无效");
        }
        if (claims.exp < Instant.now().getEpochSecond()) {
            throw new ApiException(401, "入会凭证已过期");
        }
        return claims;
    }

    private static byte[] hmac(String secret, String material) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        return mac.doFinal(material.getBytes(StandardCharsets.US_ASCII));
    }

    private static String b64(byte[] raw) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
    }
}
