package com.txhy.meeting.security;

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/** Single-node window limiter. Keys must not contain secrets, passwords, or tokens. */
public class RateLimiter {
    private final int limit;
    private final int maxKeys;
    private final long windowNanos;
    private final Map<String, Window> windows = new ConcurrentHashMap<>();
    private long lastSweep;

    public RateLimiter(int limit, Duration window) {
        this(limit, window, Integer.MAX_VALUE);
    }

    public RateLimiter(int limit, Duration window, int maxKeys) {
        if (limit < 1 || maxKeys < 1) {
            throw new IllegalArgumentException("limit");
        }
        this.limit = limit;
        this.maxKeys = maxKeys;
        this.windowNanos = window.toNanos();
    }

    public synchronized boolean allow(String key) {
        long now = System.nanoTime();
        sweep(now, false);
        Window window = windows.get(key);
        if (window == null || now - window.start > windowNanos) {
            if (window == null && windows.size() >= maxKeys) {
                sweep(now, true);
                if (windows.size() >= maxKeys) {
                    return false;
                }
            }
            windows.put(key, new Window(now, 1));
            return true;
        }
        window.count++;
        return window.count <= limit;
    }

    /** True when this key has already used its whole window. Does not increment. */
    public synchronized boolean isBlocked(String key) {
        long now = System.nanoTime();
        sweep(now, false);
        Window window = windows.get(key);
        return window != null && now - window.start <= windowNanos && window.count >= limit;
    }

    synchronized int size() {
        return windows.size();
    }

    private void sweep(long now, boolean force) {
        if (!force && now - lastSweep < windowNanos && windows.size() < 32) {
            return;
        }
        lastSweep = now;
        windows.entrySet().removeIf(entry -> now - entry.getValue().start > windowNanos);
    }

    private static final class Window {
        private final long start;
        private int count;

        private Window(long start, int count) {
            this.start = start;
            this.count = count;
        }
    }
}
