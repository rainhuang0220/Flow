package com.txhy.meeting.security;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * Rate-limit source. A forwarded header counts only when the immediate peer
 * is a trusted proxy, and then only the rightmost hop that is not itself a
 * trusted proxy. A direct client cannot pick a different bucket by sending
 * {@code X-Forwarded-For}.
 */
@Component
public class ClientAddress {
    private final List<Cidr> trusted;

    public ClientAddress(@Value("${flow.client-ip.trusted-proxies:127.0.0.1/32,::1/128,172.16.0.0/12}") String raw) {
        this.trusted = parse(raw);
    }

    public String source(HttpServletRequest request) {
        String forwarded = request.getHeader("X-Forwarded-For");
        if (forwarded == null) {
            forwarded = request.getHeader("X-Forwarded-for");
        }
        return source(request.getRemoteAddr(), forwarded);
    }

    public String source(String remoteAddr, String forwardedFor) {
        String remote = normalize(remoteAddr);
        if (!trusted(remote) || forwardedFor == null || forwardedFor.isBlank()) {
            return remote;
        }
        String[] hops = forwardedFor.split(",");
        String fallback = remote;
        for (int i = hops.length - 1; i >= 0; i--) {
            String hop = normalize(hops[i]);
            byte[] address = address(hop);
            if (address == null) {
                continue;
            }
            if (trusted(hop)) {
                fallback = hop;
                continue;
            }
            return hop;
        }
        return fallback;
    }

    private boolean trusted(String address) {
        byte[] bytes = address(address);
        if (bytes == null) {
            return false;
        }
        for (Cidr cidr : trusted) {
            if (cidr.contains(bytes)) {
                return true;
            }
        }
        return false;
    }

    static List<Cidr> parse(String raw) {
        List<Cidr> out = new ArrayList<>();
        if (raw == null || raw.isBlank()) {
            return out;
        }
        for (String part : raw.split(",")) {
            String item = part.trim();
            if (item.isEmpty()) {
                continue;
            }
            int slash = item.indexOf('/');
            if (slash < 1 || slash == item.length() - 1) {
                throw new IllegalStateException("FLOW_TRUSTED_PROXIES entry is not a CIDR");
            }
            byte[] network = address(item.substring(0, slash));
            int prefix;
            try {
                prefix = Integer.parseInt(item.substring(slash + 1));
            } catch (NumberFormatException e) {
                throw new IllegalStateException("FLOW_TRUSTED_PROXIES entry is not a CIDR");
            }
            if (network == null || prefix < 0 || prefix > network.length * 8) {
                throw new IllegalStateException("FLOW_TRUSTED_PROXIES entry is not a CIDR");
            }
            out.add(new Cidr(network, prefix));
        }
        return out;
    }

    static String normalize(String raw) {
        if (raw == null) {
            return "unknown";
        }
        String value = raw.trim();
        if (value.isEmpty() || value.length() > 64 || address(value) == null) {
            return "unknown";
        }
        return value;
    }

    /** IPv4 or IPv6 textual form. No DNS lookup. */
    static byte[] address(String raw) {
        if (raw == null) {
            return null;
        }
        String value = raw.trim();
        if (value.startsWith("[") && value.endsWith("]") && value.length() > 2) {
            value = value.substring(1, value.length() - 1);
        }
        if (value.indexOf('.') >= 0 && value.indexOf(':') < 0) {
            return ipv4(value);
        }
        if (value.indexOf(':') >= 0) {
            return ipv6(value);
        }
        return null;
    }

    private static byte[] ipv4(String value) {
        String[] parts = value.split("\\.", -1);
        if (parts.length != 4) {
            return null;
        }
        byte[] out = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (parts[i].isEmpty() || parts[i].length() > 3) {
                return null;
            }
            int octet = 0;
            for (int c = 0; c < parts[i].length(); c++) {
                char ch = parts[i].charAt(c);
                if (ch < '0' || ch > '9') {
                    return null;
                }
                octet = octet * 10 + (ch - '0');
            }
            if (octet > 255 || (parts[i].length() > 1 && parts[i].charAt(0) == '0')) {
                return null;
            }
            out[i] = (byte) octet;
        }
        return out;
    }

    private static byte[] ipv6(String value) {
        if (value.indexOf("::") != value.lastIndexOf("::")) {
            return null;
        }
        String[] halves = value.split("::", -1);
        String left = halves[0];
        String right = halves.length == 2 ? halves[1] : "";
        List<Integer> head = groups(left);
        List<Integer> tail = groups(right);
        if (head == null || tail == null) {
            return null;
        }
        int missing = 8 - head.size() - tail.size();
        if (halves.length == 1) {
            if (head.size() != 8) {
                return null;
            }
            missing = 0;
        } else if (missing < 1) {
            return null;
        }
        byte[] out = new byte[16];
        int index = 0;
        index = write(out, index, head);
        index += missing * 2;
        write(out, index, tail);
        return out;
    }

    private static List<Integer> groups(String raw) {
        List<Integer> out = new ArrayList<>();
        if (raw == null || raw.isEmpty()) {
            return out;
        }
        String[] parts = raw.split(":", -1);
        for (String part : parts) {
            if (part.indexOf('.') >= 0) {
                byte[] v4 = ipv4(part);
                if (v4 == null) {
                    return null;
                }
                out.add(((v4[0] & 0xff) << 8) | (v4[1] & 0xff));
                out.add(((v4[2] & 0xff) << 8) | (v4[3] & 0xff));
                continue;
            }
            if (part.isEmpty() || part.length() > 4) {
                return null;
            }
            int group = 0;
            for (int i = 0; i < part.length(); i++) {
                int digit = Character.digit(part.charAt(i), 16);
                if (digit < 0) {
                    return null;
                }
                group = (group << 4) | digit;
            }
            out.add(group);
        }
        return out;
    }

    private static int write(byte[] out, int index, List<Integer> groups) {
        for (int group : groups) {
            out[index++] = (byte) (group >> 8);
            out[index++] = (byte) group;
        }
        return index;
    }

    private record Cidr(byte[] network, int prefix) {
        boolean contains(byte[] address) {
            if (address.length != network.length) {
                return false;
            }
            int full = prefix / 8;
            int rest = prefix % 8;
            for (int i = 0; i < full; i++) {
                if (address[i] != network[i]) {
                    return false;
                }
            }
            if (rest == 0) {
                return true;
            }
            int mask = (0xff << (8 - rest)) & 0xff;
            return (address[full] & mask) == (network[full] & mask);
        }
    }
}
