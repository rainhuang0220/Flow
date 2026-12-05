package com.txhy.meeting.config;

import com.txhy.meeting.model.dto.IceConfigView;
import com.txhy.meeting.model.dto.IceServerView;
import com.txhy.meeting.model.dto.PublicClientConfig;
import com.txhy.meeting.security.RegistrationPolicy;
import com.txhy.meeting.security.TurnCredentials;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * What a browser is allowed to learn about the network. TURN passwords are
 * minted per user and expire. The shared secret never leaves this process.
 */
@Component
public class ClientNetworkSettings {
    private final String publicBaseUrl;
    private final List<String> stunUrls;
    private final List<String> turnUrls;
    private final String turnSecret;
    private final int ttlSeconds;
    private final String registration;
    private final int minimumPasswordLength;

    public ClientNetworkSettings(String publicBaseUrl, String stunUrls, String turnUrls,
                                 String turnSecret, int ttlSeconds) {
        this(publicBaseUrl, stunUrls, turnUrls, turnSecret, ttlSeconds, "open", false);
    }

    public ClientNetworkSettings(String publicBaseUrl, String stunUrls, String turnUrls,
                                 String turnSecret, int ttlSeconds, String registration) {
        this(publicBaseUrl, stunUrls, turnUrls, turnSecret, ttlSeconds, registration, false);
    }

    @Autowired
    public ClientNetworkSettings(
            @Value("${flow.public-base-url:}") String publicBaseUrl,
            @Value("${flow.stun-urls:stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302}") String stunUrls,
            @Value("${flow.turn-urls:}") String turnUrls,
            @Value("${flow.turn-secret:}") String turnSecret,
            @Value("${flow.turn-ttl-seconds:7200}") int ttlSeconds,
            @Value("${flow.registration:open}") String registration,
            @Value("${flow.device-test-short-passwords:false}") boolean shortPasswords) {
        this.publicBaseUrl = origin(publicBaseUrl);
        this.stunUrls = urls(stunUrls, "FLOW_STUN_URLS", "stun:", "stuns:");
        this.turnUrls = urls(turnUrls, "FLOW_TURN_URLS", "turn:", "turns:");
        this.turnSecret = turnSecret == null ? "" : turnSecret;
        this.ttlSeconds = ttlSeconds;
        boolean turn = !this.turnUrls.isEmpty();
        boolean secret = !this.turnSecret.isBlank();
        if (turn != secret) {
            throw new IllegalStateException("FLOW_TURN_URLS and FLOW_TURN_SECRET must be set together");
        }
        if (secret && this.turnSecret.length() < 32) {
            throw new IllegalStateException("FLOW_TURN_SECRET must be at least 32 characters");
        }
        if (secret && (this.turnSecret.contains("change-me") || this.turnSecret.contains("REPLACE_WITH"))) {
            throw new IllegalStateException("FLOW_TURN_SECRET is a known placeholder");
        }
        if (ttlSeconds < 60 || ttlSeconds > 86400) {
            throw new IllegalStateException("FLOW_TURN_TTL_SECONDS must be between 60 and 86400");
        }
        RegistrationPolicy policy = new RegistrationPolicy(registration, shortPasswords);
        this.registration = policy.wire();
        this.minimumPasswordLength = policy.minimumPasswordLength();
    }

    public PublicClientConfig publicConfig() {
        return new PublicClientConfig(publicBaseUrl, true, registration, minimumPasswordLength);
    }

    public IceConfigView iceFor(long userId) {
        List<IceServerView> servers = new ArrayList<>();
        if (!stunUrls.isEmpty()) {
            servers.add(new IceServerView(stunUrls, null, null));
        }
        long ttl = 0;
        if (!turnUrls.isEmpty()) {
            TurnCredentials.Minted minted = TurnCredentials.mint(
                    turnSecret, userId, Instant.now(), Duration.ofSeconds(ttlSeconds));
            servers.add(new IceServerView(turnUrls, minted.username(), minted.credential()));
            ttl = minted.ttlSeconds();
        }
        return new IceConfigView(List.copyOf(servers), !turnUrls.isEmpty(), ttl);
    }

    private static String origin(String raw) {
        if (raw == null || raw.isBlank()) {
            return "";
        }
        URI uri;
        try {
            uri = URI.create(raw.trim());
        } catch (IllegalArgumentException ex) {
            throw new IllegalStateException("FLOW_PUBLIC_BASE_URL must be an absolute http(s) origin");
        }
        if (uri.getUserInfo() != null) {
            throw new IllegalStateException("FLOW_PUBLIC_BASE_URL must not contain user info");
        }
        String scheme = uri.getScheme();
        if (scheme == null || !(scheme.equalsIgnoreCase("http") || scheme.equalsIgnoreCase("https"))) {
            throw new IllegalStateException("FLOW_PUBLIC_BASE_URL must be an absolute http(s) origin");
        }
        if (uri.getHost() == null || uri.getQuery() != null || uri.getFragment() != null) {
            throw new IllegalStateException("FLOW_PUBLIC_BASE_URL must be an origin, without a path or query");
        }
        if (uri.getPath() != null && !uri.getPath().isEmpty() && !"/".equals(uri.getPath())) {
            throw new IllegalStateException("FLOW_PUBLIC_BASE_URL must be an origin, without a path or query");
        }
        String port = uri.getPort() < 0 ? "" : ":" + uri.getPort();
        return scheme.toLowerCase(Locale.ROOT) + "://" + uri.getHost().toLowerCase(Locale.ROOT) + port;
    }

    private static List<String> urls(String raw, String name, String... schemes) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        for (String part : raw.split(",")) {
            String url = part.trim();
            if (url.isEmpty()) {
                continue;
            }
            if (url.indexOf('@') >= 0 || url.indexOf(' ') >= 0) {
                throw new IllegalStateException(name + " must not embed credentials");
            }
            boolean ok = false;
            for (String scheme : schemes) {
                if (url.regionMatches(true, 0, scheme, 0, scheme.length())) {
                    ok = true;
                    break;
                }
            }
            if (!ok) {
                throw new IllegalStateException(name + " has an unsupported URL scheme");
            }
            out.add(url);
        }
        return List.copyOf(out);
    }
}
