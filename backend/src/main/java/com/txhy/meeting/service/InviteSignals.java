package com.txhy.meeting.service;

import com.txhy.meeting.security.ApiException;
import jakarta.annotation.PreDestroy;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Process-local wake-ups only. The authenticated inbox is the source of truth. */
@Service
public class InviteSignals {
    private final ConcurrentHashMap<Long, CopyOnWriteArraySet<SseEmitter>> clients = new ConcurrentHashMap<>();
    private final ThreadPoolExecutor writers = new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(256), new ThreadPoolExecutor.CallerRunsPolicy());

    public synchronized SseEmitter subscribe(long user, long expiresAt) {
        long ttl = expiresAt - System.currentTimeMillis();
        if (ttl <= 0) throw new ApiException(401, "请先登录");
        if (writers.isShutdown()) throw new ApiException(503, "服务正在关闭，请稍后重试");
        var stream = new SseEmitter(ttl);
        stream.onCompletion(() -> remove(user, stream));
        stream.onError(error -> remove(user, stream));
        stream.onTimeout(stream::complete);
        clients.compute(user, (id, tabs) -> {
            if (tabs == null) tabs = new CopyOnWriteArraySet<>();
            if (tabs.size() >= 8) throw new ApiException(429, "请稍后重试");
            tabs.add(stream);
            return tabs;
        });
        // Subscribe before the browser takes its snapshot, including after reconnect.
        send(user, stream, SseEmitter.event().data("ready"));
        return stream;
    }

    @TransactionalEventListener
    public void created(WebPushInvitations.InviteCreated event) {
        notifyRecipient(event.recipient());
    }

    @TransactionalEventListener
    public void resolved(DirectoryService.InviteResolved event) {
        notifyRecipient(event.recipient());
    }

    private void notifyRecipient(long user) {
        var tabs = clients.get(user);
        if (tabs == null) return;
        writers.execute(() -> tabs.forEach(stream -> send(user, stream, SseEmitter.event().data("changed"))));
    }

    @Scheduled(fixedDelay = 20000)
    public void heartbeat() {
        if (!clients.isEmpty()) {
            writers.execute(() -> clients.forEach((user, tabs) ->
                    tabs.forEach(stream -> send(user, stream, SseEmitter.event().comment("ping")))));
        }
    }

    private void send(long user, SseEmitter stream, SseEmitter.SseEventBuilder event) {
        try {
            stream.send(event);
        } catch (IOException | IllegalStateException disconnected) {
            remove(user, stream);
        }
    }

    private void remove(long user, SseEmitter stream) {
        clients.computeIfPresent(user, (id, tabs) -> {
            tabs.remove(stream);
            return tabs.isEmpty() ? null : tabs;
        });
    }

    // Release long-lived requests before the web server waits for them to drain.
    @EventListener(ContextClosedEvent.class)
    @PreDestroy
    public void close() {
        SseEmitter[] pending;
        synchronized (this) {
            if (writers.isShutdown()) return;
            writers.shutdownNow();
            pending = clients.values().stream().flatMap(tabs -> tabs.stream()).toArray(SseEmitter[]::new);
            clients.clear();
        }
        for (SseEmitter stream : pending) {
            try {
                stream.complete();
            } catch (IllegalStateException disconnected) {
                // A tab may have gone away and its response already been recycled.
            }
        }
    }
}
