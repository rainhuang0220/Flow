package com.txhy.meeting.service;

import com.txhy.meeting.security.ApiException;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.event.ContextClosedEvent;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class InviteSignalsTest {
    @Test
    @SuppressWarnings("unchecked")
    void recycledResponseDoesNotPreventOtherTabsClosingBeforeBeanDestruction() {
        try (var context = new AnnotationConfigApplicationContext(InviteSignals.class)) {
            var signals = context.getBean(InviteSignals.class);
            var clients = (ConcurrentHashMap<Long, CopyOnWriteArraySet<SseEmitter>>)
                    ReflectionTestUtils.getField(signals, "clients");
            var tabs = clients.computeIfAbsent(1L, id -> new CopyOnWriteArraySet<>());
            var completions = new AtomicInteger();
            tabs.add(new SseEmitter() {
                @Override public void complete() { throw new IllegalStateException("recycled response"); }
            });
            tabs.add(new SseEmitter() {
                @Override public void complete() { completions.incrementAndGet(); }
            });
            context.publishEvent(new ContextClosedEvent(context));
            assertEquals(1, completions.get());
            assertTrue(clients.isEmpty());
            signals.close();
            assertEquals(1, completions.get());
        }
    }

    @Test
    void closingRejectsNewStreams() {
        var signals = new InviteSignals();
        long expires = System.currentTimeMillis() + 60_000;
        assertNotNull(signals.subscribe(7L, expires));
        signals.close();
        assertEquals(503, assertThrows(ApiException.class, () -> signals.subscribe(7L, expires)).getStatus());
    }
}
