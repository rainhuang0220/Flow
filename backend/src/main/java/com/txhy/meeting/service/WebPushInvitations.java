package com.txhy.meeting.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.txhy.meeting.mapper.InvitationMapper;
import com.txhy.meeting.mapper.UserMapper;
import com.txhy.meeting.security.ApiException;
import jakarta.annotation.PreDestroy;
import nl.martijndwars.webpush.AbstractPushService;
import nl.martijndwars.webpush.Encoding;
import nl.martijndwars.webpush.Notification;
import nl.martijndwars.webpush.Utils;
import org.bouncycastle.jce.provider.BouncyCastleProvider;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionalEventListener;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.Security;
import java.time.Duration;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

@Service
public class WebPushInvitations {
    private static final Logger log = LoggerFactory.getLogger(WebPushInvitations.class);
    private static final int MAX_DEVICES = 8;
    private static final int TTL_SECONDS = 120;
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(5);
    private final JdbcTemplate jdbc;
    private final InvitationMapper invitations;
    private final UserMapper users;
    private final ObjectMapper json;
    private final String publicKey;
    private final Encoder encoder;
    private final Map<String, VapidAuthorization> authorizations = new LinkedHashMap<>();
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(REQUEST_TIMEOUT).followRedirects(HttpClient.Redirect.NEVER).build();
    private final ThreadPoolExecutor queue = new ThreadPoolExecutor(2, 2, 30, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(128), Executors.defaultThreadFactory(),
            (task, executor) -> log.warn("Web Push delivery queue full"));

    public WebPushInvitations(JdbcTemplate jdbc, InvitationMapper invitations, UserMapper users, ObjectMapper json,
            @Value("${flow.push.vapid-public-key:}") String publicKey,
            @Value("${flow.push.vapid-private-key:}") String privateKey,
            @Value("${flow.push.vapid-subject:}") String subject) {
        this.jdbc = jdbc;
        this.invitations = invitations;
        this.users = users;
        this.json = json;
        this.publicKey = publicKey.trim();
        if (this.publicKey.isEmpty() && privateKey.isBlank() && subject.isBlank()) {
            encoder = null;
            return;
        }
        try {
            if (Security.getProvider("BC") == null) {
                Security.addProvider(new BouncyCastleProvider());
            }
            if (!(subject.startsWith("mailto:") || subject.startsWith("https://"))
                    || !Utils.verifyKeyPair(Utils.loadPrivateKey(privateKey.trim()),
                                            Utils.loadPublicKey(this.publicKey))) {
                throw new IllegalArgumentException("Invalid VAPID configuration");
            }
            encoder = new Encoder(this.publicKey, privateKey.trim(), subject);
        } catch (GeneralSecurityException | RuntimeException e) {
            throw new IllegalStateException("Invalid Flow Web Push VAPID configuration");
        }
    }

    public String publicKey() {
        return publicKey;
    }

    @Transactional
    public void subscribe(long userId, String endpoint, String p256dh, String auth) {
        if (encoder == null) {
            throw new ApiException(503, "此站点暂未启用会议邀请推送");
        }
        try {
            providerEndpoint(endpoint);
            if (!p256dh.matches("[A-Za-z0-9_-]{87}") || !auth.matches("[A-Za-z0-9_-]{22}")
                    || Base64.getUrlDecoder().decode(auth).length != 16) {
                throw new IllegalArgumentException();
            }
            Utils.loadPublicKey(p256dh);
        } catch (GeneralSecurityException | RuntimeException e) {
            throw new ApiException(400, "通知订阅无效或浏览器暂不受支持");
        }

        jdbc.queryForObject("SELECT id FROM `user` WHERE id = ? FOR UPDATE", Long.class, userId);
        String hash = hash(endpoint);
        var owners = jdbc.queryForList(
                "SELECT user_id FROM web_push_subscription WHERE endpoint_hash = ?", Long.class, hash);
        if (!owners.isEmpty()) {
            if (owners.get(0) != userId) {
                throw new ApiException(409, "此浏览器的通知订阅已绑定其他账号");
            }
            jdbc.update("""
                    UPDATE web_push_subscription SET p256dh = ?, auth_secret = ?
                    WHERE endpoint_hash = ? AND user_id = ?
                    """, p256dh, auth, hash, userId);
            return;
        }

        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM web_push_subscription WHERE user_id = ?", Integer.class, userId);
        if (count != null && count >= MAX_DEVICES) {
            throw new ApiException(409, "此账号的通知设备已达上限");
        }
        try {
            jdbc.update("""
                    INSERT INTO web_push_subscription(endpoint_hash, user_id, endpoint, p256dh, auth_secret)
                    VALUES (?, ?, ?, ?, ?)
                    """, hash, userId, endpoint, p256dh, auth);
        } catch (org.springframework.dao.DuplicateKeyException e) {
            throw new ApiException(409, "此浏览器的通知订阅已绑定其他账号");
        }
    }

    public void unsubscribe(long userId, String endpoint) {
        jdbc.update("DELETE FROM web_push_subscription WHERE endpoint_hash = ? AND user_id = ?",
                hash(endpoint), userId);
    }

    public record InviteCreated(long id, long recipient) {}

    @TransactionalEventListener
    public void onCommittedInvite(InviteCreated event) {
        if (encoder == null) return;
        long expires = System.nanoTime() + TimeUnit.SECONDS.toNanos(TTL_SECONDS);
        queue.execute(() -> deliver(event, expires));
    }

    private void deliver(InviteCreated event, long expires) {
        try {
            if (System.nanoTime() >= expires) return;
            var invite = invitations.findPendingForDelivery(event.recipient(), event.id());
            if (invite == null) return;
            var sender = users.findById(invite.getInviterId());
            String name = sender == null || sender.getDisplayName() == null || sender.getDisplayName().isBlank()
                    ? "好友" : sender.getDisplayName();
            byte[] payload = json.writeValueAsBytes(Map.of(
                    "type", "meeting_invite", "inviteId", Long.toString(event.id()),
                    "recipient", Long.toString(event.recipient()), "inviter", name));
            var devices = jdbc.query("""
                    SELECT endpoint_hash, endpoint, p256dh, auth_secret FROM web_push_subscription
                    WHERE user_id = ? LIMIT 8
                    """, (row, index) -> new Device(row.getString(1), row.getString(2),
                    row.getString(3), row.getString(4)), event.recipient());
            for (Device device : devices) {
                int ttl = (int) TimeUnit.NANOSECONDS.toSeconds(expires - System.nanoTime());
                if (ttl <= 0 || Thread.currentThread().isInterrupted()) return;
                send(event.recipient(), device, payload, ttl);
            }
        } catch (Exception e) {
            log.warn("Could not prepare Web Push invite delivery ({})", e.getClass().getSimpleName());
        }
    }

    private void send(long recipient, Device device, byte[] payload, int ttl) {
        try {
            providerEndpoint(device.endpoint());
            var notification = new Notification(device.endpoint(), device.key(), device.auth(), payload, ttl);
            var encrypted = encoder.encode(notification);
            URI target = providerEndpoint(encrypted.getUrl());
            var request = HttpRequest.newBuilder(target)
                    .timeout(REQUEST_TIMEOUT).header("Urgency", "high")
                    .POST(HttpRequest.BodyPublishers.ofByteArray(encrypted.getBody()));
            encrypted.getHeaders().forEach((key, value) -> {
                if ("Authorization".equalsIgnoreCase(key)) {
                    request.header(key, authorizationFor(target.getHost(), value));
                } else if (!"Crypto-Key".equalsIgnoreCase(key)) {
                    request.header(key, value);
                }
            });
            int status = http.send(request.build(), HttpResponse.BodyHandlers.discarding()).statusCode();
            if (status == 404 || status == 410) {
                jdbc.update("""
                        DELETE FROM web_push_subscription
                        WHERE endpoint_hash = ? AND user_id = ? AND p256dh = ? AND auth_secret = ?
                        """, device.hash(), recipient, device.key(), device.auth());
            } else if (status < 200 || status >= 300) {
                log.warn("Web Push provider returned HTTP {}", status);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            log.warn("Could not deliver Web Push invitation ({})", e.getClass().getSimpleName());
        }
    }

    // APNs expects reuse of the VAPID authorization until it is near expiry.
    synchronized String authorizationFor(String host, String generated) {
        long now = System.nanoTime();
        VapidAuthorization previous = authorizations.get(host);
        if (previous != null && now < previous.refreshAt()) return previous.value();
        if (previous == null && authorizations.size() >= 64) {
            authorizations.remove(authorizations.keySet().iterator().next());
        }
        authorizations.put(host, new VapidAuthorization(generated, now + TimeUnit.HOURS.toNanos(6)));
        return generated;
    }

    static URI providerEndpoint(String endpoint) {
        URI uri = URI.create(endpoint);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        boolean provider = host.equals("fcm.googleapis.com")
                || host.equals("updates.push.services.mozilla.com")
                || host.endsWith(".push.apple.com")
                || host.endsWith(".notify.windows.com");
        if (!provider || !"https".equals(uri.getScheme()) || uri.getPort() != -1
                || uri.getRawUserInfo() != null || uri.getRawFragment() != null
                || uri.getRawPath() == null || uri.getRawPath().length() < 2) {
            throw new IllegalArgumentException("Unsupported push provider");
        }
        return uri;
    }

    private static String hash(String endpoint) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(endpoint.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    @PreDestroy
    void stop() {
        queue.shutdownNow();
    }

    private record Device(String hash, String endpoint, String key, String auth) {}

    private record VapidAuthorization(String value, long refreshAt) {}

    static final class Encoder extends AbstractPushService<Encoder> {
        Encoder(String publicKey, String privateKey, String subject) throws GeneralSecurityException {
            super(publicKey, privateKey, subject);
        }

        nl.martijndwars.webpush.HttpRequest encode(Notification notification)
                throws GeneralSecurityException, java.io.IOException, org.jose4j.lang.JoseException {
            return prepareRequest(notification, Encoding.AES128GCM);
        }
    }
}
