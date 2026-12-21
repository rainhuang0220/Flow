package com.txhy.meeting.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;

@Component
public class HttpSfuGateway implements SfuGateway {
    private final String baseUrl;
    private final String internalToken;
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofMillis(800)).build();
    private final ObjectMapper mapper = new ObjectMapper();

    public HttpSfuGateway(@Value("${sfu.base-url}") String baseUrl,
                          @Value("${flow.internal-token}") String internalToken) {
        this.baseUrl = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
        this.internalToken = internalToken;
    }

    @Override
    public SfuSnapshot probeRoom(String roomCode) {
        try {
            HttpResponse<String> res = client.send(request("GET", "/internal/rooms/" + enc(roomCode), null), HttpResponse.BodyHandlers.ofString());
            return interpretProbe(res.statusCode(), res.body(), roomCode);
        } catch (Exception e) {
            return SfuSnapshot.down();
        }
    }

    /**
     * A confirmed empty room is a 200 body whose id matches and whose peer count is 0.
     * A 404 body {@code present:false, peers:0} means the process has no room object
     * (often a restart). It is not an empty live room. Anything else is unknown.
     */
    static SfuSnapshot interpretProbe(int status, String body, String roomCode) {
        JsonNode node;
        try {
            node = body == null || body.isBlank() ? null : new ObjectMapper().readTree(body);
        } catch (Exception e) {
            return SfuSnapshot.down();
        }
        if (node == null || !node.isObject()) {
            return SfuSnapshot.down();
        }
        if (status == 404) {
            if (bool(node.get("present")) == Boolean.FALSE && integral(node.get("peers")) == 0) {
                return SfuSnapshot.notInMemory();
            }
            return SfuSnapshot.down();
        }
        if (status != 200) {
            return SfuSnapshot.down();
        }
        JsonNode id = node.get("id");
        if (id == null || !id.isTextual() || !roomCode.equals(id.asText())) {
            return SfuSnapshot.down();
        }
        if (bool(node.get("present")) != Boolean.TRUE) {
            return SfuSnapshot.down();
        }
        int peers = integral(node.get("peers"));
        if (peers < 0) {
            return SfuSnapshot.down();
        }
        return SfuSnapshot.of(peers);
    }

    private static Boolean bool(JsonNode node) {
        if (node == null || !node.isBoolean()) {
            return null;
        }
        return node.booleanValue();
    }

    /** -1 means the field is not a non-negative integer. */
    private static int integral(JsonNode node) {
        if (node == null || !node.isIntegralNumber()) {
            return -1;
        }
        long value = node.asLong();
        if (value < 0 || value > Integer.MAX_VALUE) {
            return -1;
        }
        return (int) value;
    }

    @Override
    public boolean closeRoom(String roomCode) {
        try {
            HttpResponse<String> res = client.send(request("POST", "/internal/rooms/" + enc(roomCode) + "/close", ""), HttpResponse.BodyHandlers.ofString());
            return res.statusCode() >= 200 && res.statusCode() < 300;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public GrantPush pushGrant(String roomCode, String mode, Long floorPid, long floorGen,
                               Long screenPid, long screenGen) {
        return pushGrant(roomCode, mode, floorPid, floorGen, screenPid, screenGen, false, null);
    }

    @Override
    public GrantPush pushGrant(String roomCode, String mode, Long floorPid, long floorGen,
                               Long screenPid, long screenGen, boolean paused, Long hostPid) {
        ObjectNode body = mapper.createObjectNode();
        body.put("interactionPaused", paused);
        body.put("hostParticipantId", hostPid);
        body.put("mode", mode);
        if (floorPid == null) {
            body.putNull("floorParticipantId");
        } else {
            body.put("floorParticipantId", floorPid);
        }
        body.put("floorGen", floorGen);
        if (screenPid == null) {
            body.putNull("screenParticipantId");
        } else {
            body.put("screenParticipantId", screenPid);
        }
        body.put("screenGen", screenGen);
        try {
            HttpResponse<String> res = client.send(
                    request("POST", "/internal/rooms/" + enc(roomCode) + "/grant", body.toString()),
                    HttpResponse.BodyHandlers.ofString());
            if (res.statusCode() < 200 || res.statusCode() >= 300) {
                return GrantPush.FAILED;
            }
            JsonNode node = mapper.readTree(res.body());
            if (node.path("stale").asBoolean(false)) {
                return GrantPush.STALE;
            }
            if (node.path("applied").asBoolean(false)) {
                return GrantPush.APPLIED;
            }
            return GrantPush.FAILED;
        } catch (Exception e) {
            return GrantPush.FAILED;
        }
    }

    @Override
    public boolean dropParticipant(String roomCode, long participantId, long generation) {
        try {
            String body = "{\"room\":\"" + roomCode + "\",\"pid\":" + participantId + ",\"gen\":" + generation + "}";
            HttpResponse<String> res = client.send(request("POST", "/internal/peers/drop", body), HttpResponse.BodyHandlers.ofString());
            return res.statusCode() >= 200 && res.statusCode() < 300;
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    public SfuHealth ping() {
        try {
            HttpRequest req = HttpRequest.newBuilder()
                    .uri(URI.create(baseUrl + "/health"))
                    .timeout(Duration.ofMillis(800))
                    .GET()
                    .build();
            HttpResponse<String> res = client.send(req, HttpResponse.BodyHandlers.ofString());
            if (res.statusCode() != 200) {
                return new SfuHealth(false, null, null);
            }
            JsonNode node = mapper.readTree(res.body());
            return new SfuHealth(true, node.path("rooms").asInt(), node.path("peers").asInt());
        } catch (Exception e) {
            return new SfuHealth(false, null, null);
        }
    }

    private HttpRequest request(String method, String path, String body) {
        HttpRequest.Builder b = HttpRequest.newBuilder()
                .uri(URI.create(baseUrl + path))
                .timeout(Duration.ofMillis(800))
                .header("X-Flow-Internal", internalToken);
        if ("POST".equals(method)) {
            b.header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(body == null ? "" : body));
        } else {
            b.GET();
        }
        return b.build();
    }

    private static String enc(String roomCode) {
        return URLEncoder.encode(roomCode, StandardCharsets.UTF_8);
    }
}
