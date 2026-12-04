package com.txhy.meeting.service;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Real HTTP, not a fake gateway. Unknown payloads must not look like an empty room. */
class HttpSfuGatewayTest {

    @Test
    void confirmedEmptyAndOccupied() throws Exception {
        assertTrue(probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":0}", "123456789").reachable());
        assertEquals(0, probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":0}", "123456789").peers());
        assertEquals(3, probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":3}", "123456789").peers());
        SfuGateway.SfuSnapshot empty = probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":0}", "123456789");
        assertFalse(empty.absent());
        SfuGateway.SfuSnapshot absent = probe(404, "{\"present\":false,\"peers\":0}", "123456789");
        assertTrue(absent.reachable());
        assertTrue(absent.absent());
        assertEquals(0, absent.peers());
    }

    @Test
    void malformedPayloadsAreUnknown() throws Exception {
        assertUnknown(probe(200, "", "123456789"));
        assertUnknown(probe(200, "{}", "123456789"));
        assertUnknown(probe(200, "{\"peers\":null}", "123456789"));
        assertUnknown(probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":\"0\"}", "123456789"));
        assertUnknown(probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":-1}", "123456789"));
        assertUnknown(probe(200, "{\"id\":\"123456789\",\"present\":true,\"peers\":1.5}", "123456789"));
        assertUnknown(probe(200, "{\"id\":\"other\",\"present\":true,\"peers\":0}", "123456789"));
        assertUnknown(probe(200, "{\"id\":\"123456789\",\"present\":false,\"peers\":0}", "123456789"));
        assertUnknown(probe(200, "not-json", "123456789"));
        assertUnknown(probe(404, "<html>missing</html>", "123456789"));
        assertUnknown(probe(404, "{}", "123456789"));
        assertUnknown(probe(401, "{\"peers\":0}", "123456789"));
        assertUnknown(probe(500, "{\"peers\":0,\"present\":false}", "123456789"));
    }

    @Test
    void timeoutIsUnknown() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/rooms/123456789", exchange -> {
            try {
                Thread.sleep(2000);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
            byte[] body = "{}".getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
        try {
            HttpSfuGateway gateway = new HttpSfuGateway("http://127.0.0.1:" + server.getAddress().getPort(), "token");
            assertUnknown(gateway.probeRoom("123456789"));
        } finally {
            server.stop(0);
        }
    }

    private static SfuGateway.SfuSnapshot probe(int status, String body, String room) throws Exception {
        AtomicReference<String> seenToken = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/rooms/" + room, exchange -> {
            seenToken.set(exchange.getRequestHeaders().getFirst("X-Flow-Internal"));
            byte[] raw = body.getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(status, raw.length);
            exchange.getResponseBody().write(raw);
            exchange.close();
        });
        server.start();
        try {
            HttpSfuGateway gateway = new HttpSfuGateway("http://127.0.0.1:" + server.getAddress().getPort(), "token-ok");
            SfuGateway.SfuSnapshot snapshot = gateway.probeRoom(room);
            assertEquals("token-ok", seenToken.get());
            return snapshot;
        } finally {
            server.stop(0);
        }
    }

    private static void assertUnknown(SfuGateway.SfuSnapshot snapshot) {
        assertFalse(snapshot.reachable());
    }
}
