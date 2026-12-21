package com.txhy.meeting;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.txhy.meeting.service.DirectoryService;
import com.txhy.meeting.service.DeviceSessions;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.service.MeetingService;
import com.txhy.meeting.service.SchemaPatch;
import com.txhy.meeting.service.WebPushInvitations;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.result.MockMvcResultMatchers;
import org.springframework.test.web.servlet.MvcResult;

import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Friend and invitation flow on the isolated catalog flow_dev_d.
 * Refuses to delete rows in any other database.
 */
@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@RecordApplicationEvents
@TestPropertySource(properties = {
        "spring.datasource.url=jdbc:mysql://127.0.0.1:${DB_PORT:3306}/flow_dev_d?createDatabaseIfNotExist=true&useUnicode=true&characterEncoding=utf8&useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai",
        "flow.schema.catalogs=flow_dev_d",
        "flow.guests.enabled=true",
        "jwt.secret=test-jwt-secret-do-not-use-0123456789abcdef",
        "flow.admission-secret=test-admission-secret-do-not-use-0123456789",
        "flow.internal-token=test-internal-token-do-not-use"
})
class DirectoryFlowTest {
    private static final String CATALOG = "flow_dev_d";

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired MeetingService meetings;
    @Autowired DeviceSessions devices;
    @Autowired com.txhy.meeting.service.RoomGovernance governance;
    @Autowired DirectoryService directory;
    @Autowired ApplicationEvents applicationEvents;

    private static String publicPushKey;

    @DynamicPropertySource
    static void pushKeys(DynamicPropertyRegistry properties) throws Exception {
        var generator = java.security.KeyPairGenerator.getInstance("EC");
        generator.initialize(new java.security.spec.ECGenParameterSpec("secp256r1"));
        var keys = generator.generateKeyPair();
        var point = ((java.security.interfaces.ECPublicKey) keys.getPublic()).getW();
        byte[] publicBytes = new byte[65];
        publicBytes[0] = 4;
        copy32(point.getAffineX(), publicBytes, 1);
        copy32(point.getAffineY(), publicBytes, 33);
        byte[] privateBytes = new byte[32];
        copy32(((java.security.interfaces.ECPrivateKey) keys.getPrivate()).getS(), privateBytes, 0);
        var base64 = java.util.Base64.getUrlEncoder().withoutPadding();
        publicPushKey = base64.encodeToString(publicBytes);
        String secret = base64.encodeToString(privateBytes);
        properties.add("flow.push.vapid-public-key", () -> publicPushKey);
        properties.add("flow.push.vapid-private-key", () -> secret);
        properties.add("flow.push.vapid-subject", () -> "mailto:test@example.org");
    }

    private static void copy32(java.math.BigInteger number, byte[] target, int offset) {
        byte[] bytes = number.toByteArray();
        int length = Math.min(bytes.length, 32);
        System.arraycopy(bytes, bytes.length - length, target, offset + 32 - length, length);
    }

    @BeforeEach
    void reset() {
        meetings.setSkipMediaDispatch(true);
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!CATALOG.equals(catalog)) {
            throw new IllegalStateException("refusing to delete rows in catalog " + catalog);
        }
        jdbc.update("DELETE FROM meeting_lobby");
        jdbc.update("DELETE FROM guest_pass");
        jdbc.update("DELETE FROM meeting_invitation");
        jdbc.update("DELETE FROM friend_message");
        jdbc.update("DELETE FROM friendship");
        jdbc.update("DELETE FROM directory_replay");
        jdbc.update("DELETE FROM media_revoke");
        jdbc.update("DELETE FROM media_grant");
        jdbc.update("DELETE FROM admission_ticket");
        jdbc.update("DELETE FROM audit_event");
        jdbc.update("DELETE FROM transcription");
        jdbc.update("DELETE FROM meeting_participant");
        jdbc.update("DELETE FROM meeting_room");
        jdbc.update("DELETE FROM `user`");
    }

    @Test
    void friendMessagesRequireAcceptedPairAndRejectThirdParty() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        Session eve = session("eve", "Eve");
        JsonNode request = data(mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"bob\"}")).andExpect(status().isOk()).andReturn());
        long id = request.path("friendshipId").asLong();
        String path = "/api/friends/" + id + "/messages";
        String body = "{\"text\":\"secret\",\"clientId\":\"test-one\"}";
        mvc.perform(post(path).header("Authorization", bearer(ada)).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/friends/requests/" + id + "/accept").header("Authorization", bearer(bob))).andExpect(status().isOk());
        JsonNode first = data(mvc.perform(post(path).header("Authorization", bearer(ada))
                .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isOk()).andReturn());
        JsonNode replay = data(mvc.perform(post(path).header("Authorization", bearer(ada))
                .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isOk()).andReturn());
        assertEquals(first.path("id").asLong(), replay.path("id").asLong());
        mvc.perform(get(path).header("Authorization", bearer(bob))).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].text").value("secret"))
                .andExpect(jsonPath("$.data.items[0].self").value(false));
        mvc.perform(get("/api/friends/messages/unread").header("Authorization", bearer(bob))).andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].count").value(1));
        mvc.perform(post(path + "/read").header("Authorization", bearer(bob)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"through\":" + first.path("id").asLong() + "}")).andExpect(status().isOk());
        mvc.perform(get("/api/friends/messages/unread").header("Authorization", bearer(bob))).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(0));
        mvc.perform(get(path).header("Authorization", bearer(eve))).andExpect(status().isNotFound());
        mvc.perform(post(path).header("Authorization", bearer(eve)).contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/friends/" + id + "/remove").header("Authorization", bearer(bob))).andExpect(status().isOk());
        mvc.perform(get(path).header("Authorization", bearer(ada))).andExpect(status().isNotFound());
    }

    @Test
    void exactUsernameIsIdempotentAndDoesNotMatchDisplayName() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bobby");
        mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"Bobby\"}"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.message").value("用户不存在"));
        mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"bo\"}"))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"ada\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("不能添加自己"));

        JsonNode first = data(mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"bob\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.username").value("bob"))
                .andExpect(jsonPath("$.data.displayName").value("Bobby"))
                .andExpect(jsonPath("$.data.direction").value("outbound"))
                .andExpect(jsonPath("$.data.status").value("PENDING"))
                .andReturn());
        JsonNode second = data(mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"  bob  \"}"))
                .andExpect(status().isOk()).andReturn());
        assertEquals(first.path("friendshipId").asLong(), second.path("friendshipId").asLong());
        assertEquals(1, count("SELECT COUNT(*) FROM friendship"));

        String collation = jdbc.queryForObject("""
                SELECT COLLATION_NAME FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'username'
                """, String.class);
        if (collation != null && collation.endsWith("_ci")) {
            JsonNode folded = data(mvc.perform(post("/api/friends/requests").header("Authorization", bearer(ada))
                            .contentType(MediaType.APPLICATION_JSON).content("{\"username\":\"Bob\"}"))
                    .andExpect(status().isOk()).andReturn());
            assertEquals(first.path("friendshipId").asLong(), folded.path("friendshipId").asLong());
            assertEquals("bob", folded.path("username").asText());
        }
    }

    @Test
    void crossedRequestsCollapseToOneAcceptedPair() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        CyclicBarrier barrier = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<String> left = pool.submit(() -> {
                barrier.await(5, TimeUnit.SECONDS);
                return directory.request(ada.userId, "bob").status();
            });
            Future<String> right = pool.submit(() -> {
                barrier.await(5, TimeUnit.SECONDS);
                return directory.request(bob.userId, "ada").status();
            });
            left.get(10, TimeUnit.SECONDS);
            right.get(10, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        assertEquals(1, count("SELECT COUNT(*) FROM friendship"));
        assertEquals("ACCEPTED", jdbc.queryForObject("SELECT status FROM friendship", String.class));
        mvc.perform(get("/api/friends").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items[0].username").value("bob"))
                .andExpect(jsonPath("$.data.items[0].direction").value("friend"));
        mvc.perform(get("/api/friends").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items.length()").value(1));
    }

    @Test
    void acceptRejectAndCancelAreIdempotent() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        long id = request(ada, "bob").path("friendshipId").asLong();
        mvc.perform(post("/api/friends/requests/" + id + "/accept").header("Authorization", bearer(ada)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("不能接受自己的申请"));
        mvc.perform(post("/api/friends/requests/" + id + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("ACCEPTED"));
        mvc.perform(post("/api/friends/requests/" + id + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("ACCEPTED"));
        assertEquals(1, count("SELECT COUNT(*) FROM friendship WHERE status = 'ACCEPTED'"));

        Session dee = session("dee", "Dee");
        long pending = request(ada, "dee").path("friendshipId").asLong();
        mvc.perform(post("/api/friends/requests/" + pending + "/reject").header("Authorization", bearer(dee)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REJECTED"));
        mvc.perform(post("/api/friends/requests/" + pending + "/reject").header("Authorization", bearer(dee)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REJECTED"));
        long reopened = request(ada, "dee").path("friendshipId").asLong();
        assertEquals(pending, reopened);
        assertEquals("PENDING", jdbc.queryForObject("SELECT status FROM friendship WHERE id = ?", String.class, pending));

        Session gio = session("gio", "Gio");
        long outbound = request(ada, "gio").path("friendshipId").asLong();
        mvc.perform(post("/api/friends/requests/" + outbound + "/cancel").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REMOVED"));
        mvc.perform(post("/api/friends/requests/" + outbound + "/cancel").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REMOVED"));
    }

    @Test
    void pushSubscriptionsBelongToTheAuthenticatedUser() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        String path = "/api/push/subscription";
        String endpoint = "https://fcm.googleapis.com/wp/test-subscription";
        String valid = json.writeValueAsString(java.util.Map.of(
                "endpoint", endpoint, "p256dh", publicPushKey, "auth", "AAAAAAAAAAAAAAAAAAAAAA"));
        String endpointBody = json.writeValueAsString(java.util.Map.of("endpoint", endpoint));
        mvc.perform(get("/api/push/config")).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/push/config").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicKey").value(publicPushKey));
        mvc.perform(put(path).contentType(MediaType.APPLICATION_JSON).content(valid))
                .andExpect(status().isUnauthorized());
        mvc.perform(put(path).header("Authorization", bearer(ada)).contentType(MediaType.APPLICATION_JSON)
                .content(valid.replace(endpoint, "https://127.0.0.1/fixture"))).andExpect(status().isBadRequest());
        for (int attempt = 0; attempt < 2; attempt++) {
            mvc.perform(put(path).header("Authorization", bearer(ada)).contentType(MediaType.APPLICATION_JSON)
                    .content(valid)).andExpect(status().isOk());
        }
        assertEquals(1, count("SELECT COUNT(*) FROM web_push_subscription"));
        mvc.perform(put(path).header("Authorization", bearer(bob)).contentType(MediaType.APPLICATION_JSON)
                .content(valid)).andExpect(status().isConflict());
        mvc.perform(delete(path).header("Authorization", bearer(bob)).contentType(MediaType.APPLICATION_JSON)
                .content(endpointBody)).andExpect(status().isOk());
        assertEquals(1, count("SELECT COUNT(*) FROM web_push_subscription"));
        mvc.perform(delete(path).header("Authorization", bearer(ada)).contentType(MediaType.APPLICATION_JSON)
                .content(endpointBody)).andExpect(status().isOk());
        assertEquals(0, count("SELECT COUNT(*) FROM web_push_subscription"));
    }

    @Test
    void invitationRequiresAFriendAndRoomPermissionThenReplays() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        Session cee = session("cee", "Cee");
        String room = create(ada, "会前", null, 4);
        mvc.perform(post("/api/invitations").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "req-before-friend")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("需要先成为好友"));
        assertEquals(0, count("SELECT COUNT(*) FROM meeting_invitation"));

        long friendship = befriend(ada, bob);
        JsonNode sent = data(mvc.perform(post("/api/invitations").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "req-1")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("PENDING"))
                .andExpect(jsonPath("$.data.enterable").value(true))
                .andExpect(jsonPath("$.data.joinPath").value("/meeting/" + room))
                .andExpect(jsonPath("$.data.password").doesNotExist())
                .andReturn());
        JsonNode replay = data(mvc.perform(post("/api/invitations").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "req-1")))
                .andExpect(status().isOk()).andReturn());
        JsonNode samePending = data(mvc.perform(post("/api/invitations").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "req-2")))
                .andExpect(status().isOk()).andReturn());
        assertEquals(sent.path("id").asLong(), replay.path("id").asLong());
        assertEquals(sent.path("id").asLong(), samePending.path("id").asLong());
        assertEquals(1, count("SELECT COUNT(*) FROM meeting_invitation"));
        var pushEvents = applicationEvents.stream(WebPushInvitations.InviteCreated.class).toList();
        assertEquals(java.util.List.of(new WebPushInvitations.InviteCreated(sent.path("id").asLong(), bob.userId)),
                pushEvents);
        assertEquals(0, activeParticipants(room, bob.userId));

        mvc.perform(post("/api/invitations").header("Authorization", bearer(cee))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "req-cee")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("需要先成为好友"));
        befriend(bob, cee);
        mvc.perform(post("/api/invitations").header("Authorization", bearer(cee))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "req-cee-room")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("没有权限"));
        mvc.perform(get("/api/invitations/" + sent.path("id").asLong()).header("Authorization", bearer(cee)))
                .andExpect(status().isNotFound());
        assertTrue(friendship > 0);
    }

    private String dueMeeting(Session host) throws Exception {
        String room = data(mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"周会\",\"scheduledAt\":" + (System.currentTimeMillis() + 60000) + "}"))
                .andExpect(status().isOk()).andReturn()).path("roomId").asText();
        jdbc.update("UPDATE meeting_room SET scheduled_at = ? WHERE room_id = ?", System.currentTimeMillis() - 1, room);
        return room;
    }

    @Test
    void scheduledRoomStillExpiresWhenHostNeverArrives() throws Exception {
        Session host = session("ada", "Ada");
        Session early = session("bob", "Bob");
        String room = dueMeeting(host);
        long id = jdbc.queryForObject("SELECT id FROM meeting_room WHERE room_id=?", Long.class, room);
        long pid = meetings.join(room, null, early.userId, "127.0.0.1").getParticipantId();
        meetings.leave(pid, early.userId);
        long seq = jdbc.queryForObject("SELECT admit_seq FROM meeting_room WHERE id=?", Long.class, id);
        jdbc.update("UPDATE meeting_participant SET join_time=NOW() - INTERVAL 25 MINUTE, leave_time=NOW() - INTERVAL 20 MINUTE WHERE id=?", pid);
        assertTrue(meetings.endIfIdle(id, room, seq, java.time.LocalDateTime.now().minusMinutes(10)));
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE id=?", Integer.class, id));
    }

    @Test
    void scheduledRoomWaitsForHostAfterEarlyParticipantLeaves() throws Exception {
        Session host = session("ada", "Ada");
        Session early = session("bob", "Bob");
        String room = dueMeeting(host);
        long id = jdbc.queryForObject("SELECT id FROM meeting_room WHERE room_id=?", Long.class, room);
        long pid = meetings.join(room, null, early.userId, "127.0.0.1").getParticipantId();
        jdbc.update("UPDATE meeting_participant SET join_time = NOW() - INTERVAL 20 MINUTE WHERE id=?", pid);
        meetings.leave(pid, early.userId);
        meetings.leave(pid, early.userId);
        assertEquals(1, jdbc.queryForObject("SELECT status FROM meeting_room WHERE id=?", Integer.class, id));
        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM meeting_participant WHERE room_id=? AND leave_time IS NULL", Integer.class, id));
        long seq = jdbc.queryForObject("SELECT admit_seq FROM meeting_room WHERE id=?", Long.class, id);
        assertFalse(meetings.endIfIdle(id, room, seq, java.time.LocalDateTime.now().minusMinutes(10)));
        long owner = meetings.join(room, null, host.userId, "127.0.0.1").getParticipantId();
        long member = meetings.join(room, null, early.userId, "127.0.0.1").getParticipantId();
        assertNotEquals(pid, member);
        meetings.leave(owner, host.userId);
        meetings.leave(member, early.userId);
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE id=?", Integer.class, id));
    }

    @Test
    void scheduledInvitationsSurviveUntilFirstSuccessfulJoin() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        befriend(ada, bob);
        long future = System.currentTimeMillis() + 3600000;
        String body = """
                {"roomName":"周会","mode":"hosted","scheduledAt":%d,"password":"secret"}
                """;
        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content(body.formatted(1)))
                .andExpect(status().isBadRequest());
        String room = data(mvc.perform(post("/api/meeting/create").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content(body.formatted(future)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.status").value(2))
                .andExpect(jsonPath("$.data.mode").value("hosted"))
                .andExpect(jsonPath("$.data.startTime").doesNotExist()).andReturn()).path("roomId").asText();
        JsonNode card = invite(ada, room, "bob", "early");
        assertEquals(future, card.path("scheduledAt").asLong());
        mvc.perform(get("/api/inbox").header("Authorization", bearer(bob)))
                .andExpect(jsonPath("$.data.items[0].scheduledAt").value(future));
        mvc.perform(get("/api/meeting/mine?status=2").header("Authorization", bearer(bob)))
                .andExpect(jsonPath("$.data.total").value(0));
        mvc.perform(post("/api/invitations/" + card.path("id") + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.joinPath").value("/meeting/" + room));
        for (Session user : new Session[]{ada, bob}) {
            mvc.perform(get("/api/meeting/mine?status=2").header("Authorization", bearer(user)))
                    .andExpect(jsonPath("$.data.total").value(1))
                    .andExpect(jsonPath("$.data.items[0].scheduledAt").value(future));
            mvc.perform(post("/api/meeting/join").header("Authorization", bearer(user))
                            .contentType(MediaType.APPLICATION_JSON).content("{\"roomId\":\"" + room + "\"}"))
                    .andExpect(status().isConflict());
            assertEquals(0, activeParticipants(room, user.userId));
        }
        mvc.perform(post("/api/meeting/" + room + "/cancel-schedule").header("Authorization", bearer(bob)))
                .andExpect(status().isForbidden());
        jdbc.update("UPDATE meeting_room SET scheduled_at = ? WHERE room_id = ?", System.currentTimeMillis() - 1, room);
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isForbidden());
        assertEquals(2, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id=?", Integer.class, room));
        join(ada, room, null);
        mvc.perform(get("/api/meeting/mine?status=1").header("Authorization", bearer(bob)))
                .andExpect(jsonPath("$.data.items[0].roomId").value(room))
                .andExpect(jsonPath("$.data.items[0].startTime").isNotEmpty());
        mvc.perform(post("/api/meeting/" + room + "/cancel-schedule").header("Authorization", bearer(ada)))
                .andExpect(status().isConflict());
        join(bob, room, "secret");

        String cancelled = data(mvc.perform(post("/api/meeting/create").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON).content(body.formatted(future)))
                .andExpect(status().isOk()).andReturn()).path("roomId").asText();
        long id = invite(ada, cancelled, "bob", "cancel").path("id").asLong();
        mvc.perform(post("/api/meeting/" + cancelled + "/cancel-schedule").header("Authorization", bearer(ada)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/invitations/" + id + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isForbidden());
    }

    @Test
    void acceptFollowsPasswordCapacityAndEndedRoom() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        Session filler = session("full", "Full");
        befriend(ada, bob);
        String secret = "room-secret-42";
        String privateRoom = create(ada, "私密", secret, 4);
        long inviteId = invite(ada, privateRoom, "bob", "pw-1").path("id").asLong();
        mvc.perform(post("/api/invitations/" + inviteId + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("ACCEPTED"))
                .andExpect(jsonPath("$.data.enterable").value(true))
                .andExpect(jsonPath("$.data.hasPassword").value(true))
                .andExpect(jsonPath("$.data.joinPath").value("/meeting/" + privateRoom))
                .andExpect(content().string(not(containsString(secret))));
        mvc.perform(post("/api/invitations/" + inviteId + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("ACCEPTED"));
        assertEquals(0, activeParticipants(privateRoom, bob.userId));
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + privateRoom + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("这是私密会议，请输入密码"))
                .andExpect(content().string(not(containsString(secret))));
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + privateRoom + "\",\"password\":\"" + secret + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.joinToken").isNotEmpty())
                .andExpect(content().string(not(containsString(secret))));
        assertEquals(1, activeParticipants(privateRoom, bob.userId));

        String crowded = create(ada, "满员", null, 2);
        join(ada, crowded, null);
        join(filler, crowded, null);
        long crowdedInvite = invite(ada, crowded, "bob", "full-1").path("id").asLong();
        mvc.perform(post("/api/invitations/" + crowdedInvite + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.enterable").value(true));
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + crowded + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("会议室人数已满"));
        assertEquals(0, activeParticipants(crowded, bob.userId));

        String ending = create(ada, "结束", null, 4);
        long endingInvite = invite(ada, ending, "bob", "end-1").path("id").asLong();
        mvc.perform(post("/api/invitations/" + endingInvite + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/meeting/end/" + ending).header("Authorization", bearer(ada)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/invitations/" + endingInvite + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("会议已结束"));
        mvc.perform(get("/api/invitations/" + endingInvite).header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("EXPIRED"))
                .andExpect(jsonPath("$.data.enterable").value(false))
                .andExpect(jsonPath("$.data.joinPath").value(org.hamcrest.Matchers.nullValue()));
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + ending + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("会议已结束"));
    }

    @Test
    void unfriendOrLostPermissionClosesTheOldInvite() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        Session dee = session("dee", "Dee");
        long pair = befriend(ada, bob);
        befriend(bob, dee);
        String room = create(ada, "权限", null, 4);
        join(ada, room, null);
        long fromHost = invite(ada, room, "bob", "host-1").path("id").asLong();
        mvc.perform(post("/api/friends/" + pair + "/remove").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("REMOVED"));
        mvc.perform(post("/api/invitations").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, "bob", "after-unfriend")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("需要先成为好友"));
        mvc.perform(post("/api/invitations/" + fromHost + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("邀请已失效"));
        mvc.perform(get("/api/invitations/" + fromHost).header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("EXPIRED"))
                .andExpect(jsonPath("$.data.enterable").value(false));

        befriend(ada, bob);
        long fresh = invite(ada, room, "bob", "host-2").path("id").asLong();
        assertNotEquals(fromHost, fresh);
        mvc.perform(post("/api/invitations/" + fromHost + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isForbidden());

        join(bob, room, null);
        long fromBob = invite(bob, room, "dee", "bob-1").path("id").asLong();
        long bobParticipant = jdbc.queryForObject("""
                SELECT p.id FROM meeting_participant p
                JOIN meeting_room r ON r.id = p.room_id
                WHERE r.room_id = ? AND p.user_id = ? AND p.leave_time IS NULL
                """, Long.class, room, bob.userId);
        meetings.leave(bobParticipant, bob.userId);
        mvc.perform(post("/api/invitations/" + fromBob + "/accept").header("Authorization", bearer(dee)))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("邀请已失效"));
        assertEquals(1, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room).intValue());
        mvc.perform(post("/api/invitations/" + fresh + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.enterable").value(true));
    }

    @Test
    void historyMeetingIsIdempotentAndHidesOtherUsers() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        Session cee = session("cee", "Cee");
        Session filler = session("full", "Full");
        befriend(ada, bob);
        String secret = "history-secret-7";
        String source = create(ada, "旧会", null, 4);
        join(ada, source, null);
        join(bob, source, null);
        join(filler, source, null);
        mvc.perform(post("/api/meeting/end/" + source).header("Authorization", bearer(ada)))
                .andExpect(status().isOk());

        mvc.perform(get("/api/friends/history/" + source + "/contacts").header("Authorization", bearer(cee)))
                .andExpect(status().isForbidden());
        mvc.perform(get("/api/friends/history/" + source + "/contacts").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].username").value("bob"))
                .andExpect(jsonPath("$.data.length()").value(1));
        mvc.perform(post("/api/friends/history/meetings").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(historyBody(source, "续会", secret, "cee", "hist-cee")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("对方不是这场会议的联系人"));
        mvc.perform(post("/api/friends/history/meetings").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(historyBody(source, "续会", secret, "full", "hist-full")))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("需要先成为好友"));
        mvc.perform(post("/api/friends/history/meetings").header("Authorization", bearer(cee))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(historyBody(source, "续会", secret, "bob", "hist-cee-2")))
                .andExpect(status().isForbidden());

        JsonNode created = data(mvc.perform(post("/api/friends/history/meetings").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(historyBody(source, "续会", secret, "bob", "hist-1")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.replayed").value(false))
                .andExpect(jsonPath("$.data.hasPassword").value(true))
                .andExpect(jsonPath("$.data.invitations[0].inviteeUsername").value("bob"))
                .andExpect(content().string(not(containsString(secret))))
                .andReturn());
        JsonNode replayed = data(mvc.perform(post("/api/friends/history/meetings").header("Authorization", bearer(ada))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(historyBody(source, "续会", secret, "bob", "hist-1")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.replayed").value(true))
                .andExpect(content().string(not(containsString(secret))))
                .andReturn());
        assertEquals(created.path("roomId").asText(), replayed.path("roomId").asText());
        assertNotEquals(source, created.path("roomId").asText());
        assertEquals(1, count("SELECT COUNT(*) FROM meeting_room WHERE room_name = '续会'"));
        long freshInvite = created.path("invitations").path(0).path("id").asLong();
        mvc.perform(post("/api/invitations/" + freshInvite + "/accept").header("Authorization", bearer(bob)))
                .andExpect(status().isOk());
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + created.path("roomId").asText() + "\",\"password\":\"" + secret + "\"}"))
                .andExpect(status().isOk())
                .andExpect(content().string(not(containsString(secret))));
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(bob))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + source + "\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("会议已结束"));
    }

    @Test
    void committedInviteWakesOnlyRecipientTabsAndCatchesUpAcrossRequests() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        befriend(ada, bob);
        String room = create(ada, "实时邀请", null, 4);
        String endpoint = "/api/inbox/events";
        mvc.perform(get(endpoint)).andExpect(status().isUnauthorized());
        var other = mvc.perform(get(endpoint).header("Authorization", bearer(ada)))
                .andExpect(MockMvcResultMatchers.request().asyncStarted()).andReturn();
        var first = mvc.perform(get(endpoint).header("Authorization", bearer(bob)))
                .andExpect(MockMvcResultMatchers.request().asyncStarted())
                .andExpect(content().contentTypeCompatibleWith(MediaType.TEXT_EVENT_STREAM))
                .andExpect(MockMvcResultMatchers.header().string("X-Accel-Buffering", "no")).andReturn();
        var second = mvc.perform(get(endpoint).header("Authorization", bearer(bob))).andReturn();
        String ready = "data:ready\n\n";
        String changed = "data:changed\n\n";
        assertEquals(ready, first.getResponse().getContentAsString());
        long id = invite(ada, room, "bob", "live-1").path("id").asLong();
        await().atMost(2, TimeUnit.SECONDS).untilAsserted(() -> {
            assertEquals(ready + changed, first.getResponse().getContentAsString());
            assertEquals(ready + changed, second.getResponse().getContentAsString());
        });
        assertEquals(ready, other.getResponse().getContentAsString());
        mvc.perform(get("/api/inbox").header("Authorization", bearer(bob)))
                .andExpect(jsonPath("$.data.items[0].id").value(id));
        mvc.perform(post("/api/invitations/" + id + "/reject").header("Authorization", bearer(bob)))
                .andExpect(status().isOk());
        await().atMost(2, TimeUnit.SECONDS).untilAsserted(() ->
                assertEquals(ready + changed + changed, first.getResponse().getContentAsString()));
        for (MvcResult result : java.util.List.of(first, second, other)) {
            result.getRequest().getAsyncContext().complete();
        }
    }

    @Test
    void inboxPagesOnlyTheCallersItems() throws Exception {
        Session ada = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        Session dee = session("dee", "Dee");
        Session gio = session("gio", "Gio");
        Session cee = session("cee", "Cee");
        befriend(ada, gio);
        request(bob, "ada");
        request(dee, "ada");
        String room = create(gio, "收件", null, 4);
        long inviteId = invite(gio, room, "ada", "in-1").path("id").asLong();

        Set<String> seen = new HashSet<>();
        String cursor = null;
        int pages = 0;
        do {
            var request = get("/api/inbox").header("Authorization", bearer(ada)).param("limit", "1");
            if (cursor != null) request.param("cursor", cursor);
            JsonNode page = data(mvc.perform(request)
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.limit").value(1))
                    .andReturn());
            assertTrue(page.path("items").size() <= 1);
            if (page.path("items").size() == 1) {
                JsonNode item = page.path("items").path(0);
                assertTrue(seen.add(item.path("kind").asText() + ":" + item.path("id").asLong()));
            }
            cursor = page.path("nextCursor").isNull() ? null : page.path("nextCursor").asText();
            pages++;
        } while (cursor != null && pages < 6);
        assertEquals(3, seen.size());
        assertTrue(seen.contains("meeting_invite:" + inviteId));
        assertNull(cursor);

        mvc.perform(get("/api/inbox?limit=1000").header("Authorization", bearer(ada)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.limit").value(50));
        mvc.perform(get("/api/inbox?cursor=nope").header("Authorization", bearer(ada)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("参数不合法"));
        mvc.perform(get("/api/inbox").header("Authorization", bearer(cee)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items.length()").value(0));
        mvc.perform(get("/api/friends").header("Authorization", bearer(cee)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.items.length()").value(0));
        mvc.perform(get("/api/invitations/" + inviteId).header("Authorization", bearer(cee)))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/invitations/" + inviteId + "/accept").header("Authorization", bearer(cee)))
                .andExpect(status().isNotFound());
    }

    @Test
    void oldDatabaseGainsTheDirectoryTables() {
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!CATALOG.equals(catalog)) {
            throw new IllegalStateException("refusing to upgrade catalog " + catalog);
        }
        jdbc.update("DROP TABLE IF EXISTS friend_message");
        jdbc.update("DROP TABLE IF EXISTS meeting_invitation");
        jdbc.update("DROP TABLE IF EXISTS friendship");
        jdbc.update("DROP TABLE IF EXISTS directory_replay");
        try {
            assertEquals(0, tableCount("friendship"));
            new SchemaPatch(jdbc, CATALOG).afterSingletonsInstantiated();
            new SchemaPatch(jdbc, CATALOG).afterSingletonsInstantiated();
            assertEquals(1, tableCount("friendship"));
            assertEquals(1, tableCount("meeting_invitation"));
            assertEquals(1, tableCount("directory_replay"));
            assertEquals(1, tableCount("friend_message"));
            assertTrue(uniqueColumns("friendship", "uk_friend_pair") >= 2);
            assertEquals(1, uniqueColumns("meeting_invitation", "uk_invite_active"));
            assertTrue(uniqueColumns("directory_replay", "PRIMARY") >= 3);
        } finally {
            new SchemaPatch(jdbc, CATALOG).afterSingletonsInstantiated();
        }
    }

    private int tableCount(String table) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM information_schema.TABLES
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?
                """, Integer.class, table);
        return count == null ? 0 : count;
    }

    private int uniqueColumns(String table, String index) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? AND NON_UNIQUE = 0
                """, Integer.class, table, index);
        return count == null ? 0 : count;
    }

    private JsonNode request(Session from, String username) throws Exception {
        return data(mvc.perform(post("/api/friends/requests").header("Authorization", bearer(from))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\"}"))
                .andExpect(status().isOk()).andReturn());
    }

    private long befriend(Session from, Session to) throws Exception {
        long id = request(from, to.username).path("friendshipId").asLong();
        String status = data(mvc.perform(post("/api/friends/requests/" + id + "/accept")
                        .header("Authorization", bearer(to)))
                .andExpect(status().isOk()).andReturn()).path("status").asText();
        if (!"ACCEPTED".equals(status) && !"friend".equals(data(mvc.perform(get("/api/friends")
                .header("Authorization", bearer(from))).andReturn()).path("items").path(0).path("direction").asText())) {
            assertEquals("ACCEPTED", status);
        }
        assertEquals("ACCEPTED", jdbc.queryForObject(
                "SELECT status FROM friendship WHERE id = ?", String.class, id));
        return id;
    }

    private JsonNode invite(Session from, String room, String username, String clientRequestId) throws Exception {
        return data(mvc.perform(post("/api/invitations").header("Authorization", bearer(from))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(inviteBody(room, username, clientRequestId)))
                .andExpect(status().isOk()).andReturn());
    }

    private static String inviteBody(String room, String username, String clientRequestId) {
        return "{\"roomId\":\"" + room + "\",\"username\":\"" + username + "\",\"clientRequestId\":\"" + clientRequestId + "\"}";
    }

    private static String historyBody(String source, String name, String password, String username, String clientRequestId) {
        return "{\"sourceRoomId\":\"" + source + "\",\"roomName\":\"" + name + "\",\"password\":\"" + password
                + "\",\"usernames\":[\"" + username + "\"],\"clientRequestId\":\"" + clientRequestId + "\"}";
    }

    private int activeParticipants(String room, long userId) {
        Integer count = jdbc.queryForObject("""
                SELECT COUNT(*) FROM meeting_participant p
                JOIN meeting_room r ON r.id = p.room_id
                WHERE r.room_id = ? AND p.user_id = ? AND p.leave_time IS NULL
                """, Integer.class, room, userId);
        return count == null ? 0 : count;
    }

    private int count(String sql) {
        Integer count = jdbc.queryForObject(sql, Integer.class);
        return count == null ? 0 : count;
    }

    private JsonNode data(MvcResult result) throws Exception {
        return json.readTree(result.getResponse().getContentAsString()).path("data");
    }

    private Session session(String username, String displayName) throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\",\"displayName\":\"" + displayName + "\"}"))
                .andExpect(status().isOk());
        MvcResult result = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode body = data(result);
        return new Session(body.path("token").asText(), body.path("userId").asLong(), username);
    }

    private String create(Session host, String name, String password, int max) throws Exception {
        String body = password == null
                ? "{\"roomName\":\"" + name + "\",\"maxParticipants\":" + max + "}"
                : "{\"roomName\":\"" + name + "\",\"password\":\"" + password + "\",\"maxParticipants\":" + max + "}";
        MvcResult result = mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.password").doesNotExist())
                .andReturn();
        return data(result).path("roomId").asText();
    }

    private void join(Session user, String room, String password) throws Exception {
        String body = password == null
                ? "{\"roomId\":\"" + room + "\"}"
                : "{\"roomId\":\"" + room + "\",\"password\":\"" + password + "\"}";
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(user))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk());
    }

    private static String bearer(Session session) {
        return "Bearer " + session.token;
    }

    @Test
    void deviceSingleUsePairingAndHandover() throws Exception {
        Session host = session("ada", "Ada");
        Session other = session("bob", "Bob");
        String room = create(host, "接力", null, 4);
        String a = "a".repeat(32), b = "b".repeat(32);
        long uid = host.userId;
        var join = meetings.join(room, null, uid, "127.0.0.1", a);
        assertEquals(1, join.getDeviceVersion());
        var first = meetings.verifyTicket(join.getTicket());
        meetings.confirmConnected(room, first.pid(), first.gen());
        assertThrows(ApiException.class, () -> meetings.join(room, null, uid, "127.0.0.1", b));
        assertThrows(ApiException.class, () -> meetings.reissue(room, uid));
        var offer = devices.exchange(uid, "offer", new DeviceSessions.Request(room, null, a, null, "v=0 offer"));
        assertTrue(offer.code().matches("[0-9]{8}"));
        var answer = new DeviceSessions.Request(room, offer.code(), b, null, "v=0 answer");
        assertThrows(ApiException.class, () -> devices.exchange(other.userId, "read", answer));
        assertThrows(ApiException.class, () -> devices.exchange(uid, "poll", answer));
        assertEquals("v=0 offer", devices.exchange(uid, "read", answer).sdp());
        devices.exchange(uid, "answer", answer);
        assertThrows(ApiException.class, () -> devices.exchange(uid, "answer", answer));
        var poll = new DeviceSessions.Request(room, offer.code(), a, null, null);
        assertEquals("v=0 answer", devices.exchange(uid, "poll", poll).sdp());
        assertThrows(ApiException.class, () -> devices.exchange(uid, "read", answer));
        var stale = meetings.reissue(room, uid, a);
        devices.exchange(uid, "transfer", new DeviceSessions.Request(room, null, a, b, null));
        assertEquals("pending", devices.exchange(uid, "status", poll).state());
        assertThrows(ApiException.class, () -> devices.exchange(uid, "complete", answer));
        assertThrows(ApiException.class, () -> meetings.verifyTicket(stale.getTicket()));
        assertThrows(ApiException.class, () -> meetings.reissue(room, uid, a));
        meetings.leaveFromDevice(first.pid(), uid, a);
        var second = meetings.verifyTicket(meetings.reissue(room, uid, b).getTicket());
        assertEquals(first.pid(), second.pid());
        assertEquals(first.hostPid(), second.hostPid());
        assertTrue(second.gen() > first.gen());
        assertThrows(ApiException.class, () -> devices.exchange(uid, "complete", answer));
        meetings.confirmConnected(room, second.pid(), second.gen());
        assertEquals("primary", devices.exchange(uid, "complete", answer).state());
        assertEquals("primary", devices.exchange(uid, "complete", answer).state());
        assertEquals("moved", devices.exchange(uid, "status", poll).state());
        meetings.leaveFromDevice(first.pid(), uid, a);
        meetings.leaveFromDevice(first.pid(), uid, null);
        assertEquals(first.pid(), meetings.reissue(room, uid, b).getParticipantId());
        assertEquals(1, jdbc.queryForObject("SELECT COUNT(*) FROM meeting_participant WHERE user_id = ?", Integer.class, uid));
        meetings.leaveFromDevice(second.pid(), uid, b);
        assertThrows(ApiException.class, () -> meetings.reissue(room, uid, b));
    }

    @Test
    void deviceTimeoutRestoresOnlyTheOriginalSeat() throws Exception {
        Session host = session("ada", "Ada");
        String room = create(host, "超时", null, 4);
        String a = "a".repeat(32), b = "b".repeat(32);
        long uid = host.userId;
        var first = meetings.verifyTicket(meetings.join(room, null, uid, "127.0.0.1", a).getTicket());
        meetings.confirmConnected(room, first.pid(), first.gen());
        var req = new DeviceSessions.Request(room, null, a, b, null);
        devices.exchange(uid, "transfer", req);
        var pending = meetings.reissue(room, uid, b);
        meetings.leaveFromDevice(first.pid(), uid, b);
        jdbc.update("UPDATE meeting_participant SET transfer_deadline = 1 WHERE id = ?", first.pid());
        assertThrows(ApiException.class, () -> meetings.verifyTicket(pending.getTicket()));
        assertThrows(ApiException.class, () -> meetings.reissue(room, uid, b));
        assertEquals("primary", devices.exchange(uid, "status", req).state());
        assertThrows(ApiException.class, () -> meetings.verifyTicket(pending.getTicket()));
        assertEquals(first.pid(), meetings.verifyTicket(meetings.reissue(room, uid, a).getTicket()).pid());
        meetings.leaveFromDevice(first.pid(), uid, a);
    }

    @Test
    void deviceRecoveryRequiresConfirmedAbsenceAndExplicitAdmission() throws Exception {
        Session host = session("ada", "Ada");
        Session bob = session("bob", "Bob");
        String room = create(host, "断电", "333333", 4);
        String a = "a".repeat(32), b = "b".repeat(32);
        long uid = bob.userId;
        var seat = meetings.verifyTicket(meetings.join(room, "333333", uid, "127.0.0.1", a).getTicket());
        meetings.confirmConnected(room, seat.pid(), seat.gen());
        meetings.markDisconnected(room, seat.pid(), seat.gen());
        assertThrows(ApiException.class, () -> meetings.join(room, "333333", uid, "127.0.0.1", b));
        jdbc.update("UPDATE meeting_participant SET disconnected_at=NOW()-INTERVAL 3 MINUTE WHERE id=?", seat.pid());
        assertThrows(ApiException.class, () -> meetings.reissue(room, uid, b));
        assertThrows(ApiException.class, () -> meetings.join(room, null, uid, "127.0.0.1", b));
        var recovered = meetings.join(room, "333333", uid, "127.0.0.1", b);
        assertThrows(ApiException.class, () -> meetings.join(room, "333333", uid, "127.0.0.1", a));
        assertThrows(ApiException.class, () -> meetings.reissue(room, uid, a));
        assertEquals(seat.pid(), meetings.verifyTicket(recovered.getTicket()).pid());
        meetings.leaveFromDevice(seat.pid(), uid, b);
    }

    @Test
    void deviceLegacySeatRemainsUsable() throws Exception {
        Session host = session("ada", "Ada");
        String room = create(host, "旧版", null, 4);
        var join = meetings.join(room, null, host.userId, "127.0.0.1");
        assertNull(join.getDeviceVersion());
        var claim = meetings.verifyTicket(join.getTicket());
        meetings.confirmConnected(room, claim.pid(), claim.gen());
        String device = "a".repeat(32);
        assertThrows(ApiException.class, () -> meetings.join(room, null, host.userId, "127.0.0.1", device));
        assertThrows(ApiException.class, () -> devices.exchange(host.userId, "offer",
                new DeviceSessions.Request(room, null, device, null, "v=0")));
        assertEquals(claim.pid(), meetings.reissue(room, host.userId).getParticipantId());
        meetings.leave(claim.pid(), host.userId);
    }

    private org.springframework.test.web.servlet.ResultActions control(Session actor, String room, String action, long target, boolean flag) throws Exception {
        return mvc.perform(post("/api/meeting/" + room + "/governance").header("Authorization", bearer(actor))
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"action\":\"" + action + "\",\"target\":" + target + ",\"enabled\":" + flag + "}"));
    }

    private org.springframework.test.web.servlet.ResultActions admission(Session user, String room) throws Exception {
        return mvc.perform(post("/api/meeting/join").header("Authorization",bearer(user))
                .contentType(MediaType.APPLICATION_JSON).content("{\"roomId\":\"" + room + "\"}"));
    }

    @Test
    void waitingBeforeHostDoesNotStartRoomAndLockCancelsPendingTicket() throws Exception {
        var host = session("teacher", "Teacher");
        var member = session("student", "Student");
        String room = dueMeeting(host);
        control(host, room, "waiting", 0, true).andExpect(status().isOk());
        admission(member,room).andExpect(status().is(428));
        admission(member,room).andExpect(status().is(428));
        assertEquals(2,jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id=?",Integer.class,room));
        assertEquals(0,jdbc.queryForObject("SELECT COUNT(*) FROM admission_ticket",Integer.class));
        assertEquals(0,jdbc.queryForObject("SELECT COUNT(*) FROM meeting_participant",Integer.class));
        join(host,room,null);
        mvc.perform(get("/api/meeting/"+room+"/governance").header("Authorization",bearer(host)))
                .andExpect(jsonPath("$.data.requests.length()").value(1));
        control(member,room,"approve",member.userId,true).andExpect(status().isForbidden());
        control(host,room,"deny",member.userId,true).andExpect(status().isOk());
        admission(member,room).andExpect(status().is(428));
        mvc.perform(delete("/api/meeting/"+room+"/lobby").header("Authorization",bearer(member))).andExpect(status().isOk());
        control(host,room,"approve",member.userId,true).andExpect(status().isConflict());
        admission(member,room).andExpect(status().is(428));
        control(host,room,"approve",member.userId,true).andExpect(status().isOk());
        var pending = meetings.join(room,null,member.userId,"localhost");
        control(host,room,"lock",0,true).andExpect(status().isOk());
        org.junit.jupiter.api.Assertions.assertThrows(com.txhy.meeting.security.ApiException.class, ()->meetings.verifyTicket(pending.getTicket()));
        admission(member,room).andExpect(status().isConflict());
        control(host,room,"lock",0,false).andExpect(status().isOk());
        admission(member,room).andExpect(status().is(428));
    }

    @Test
    void lateHostInScheduledMeetingAdvancesExistingPolicy() throws Exception {
        var host = session("prof", "Professor");
        var first = session("student", "Student");
        String room = dueMeeting(host);
        var early = meetings.verifyTicket(meetings.join(room,null,first.userId,"localhost").getTicket());
        assertNull(early.hostPid());
        var hostAdmission = meetings.verifyTicket(meetings.join(room,null,host.userId,"localhost").getTicket());
        assertEquals(hostAdmission.pid(),hostAdmission.hostPid());
        assertTrue(hostAdmission.floorGen() > early.floorGen());
        assertTrue(hostAdmission.screenGen() > early.screenGen());
        assertEquals(hostAdmission.pid(),jdbc.queryForObject(
                "SELECT host_pid FROM media_grant WHERE room_code=? ORDER BY id DESC LIMIT 1",Long.class,room));
    }

    @Test
    void simultaneousApprovalsCompeteForJustOneRemainingSeat() throws Exception {
        var host = session("host", "Host");
        var alice = session("alice", "Alice");
        var bob = session("bob", "Bob");
        String room = create(host, "Two seats", null, 2);
        join(host,room,null);
        control(host,room,"waiting",0,true).andExpect(status().isOk());
        for (var member : java.util.List.of(alice,bob)) {
            admission(member,room).andExpect(status().is(428));
            control(host,room,"approve",member.userId,true).andExpect(status().isOk());
        }
        var start = new java.util.concurrent.CyclicBarrier(2);
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            java.util.function.Function<Session, java.util.concurrent.Callable<Integer>> attempt = member -> () -> {
                start.await(5,java.util.concurrent.TimeUnit.SECONDS);
                return admission(member,room).andReturn().getResponse().getStatus();
            };
            var a = pool.submit(attempt.apply(alice));
            var b = pool.submit(attempt.apply(bob));
            assertEquals(java.util.Set.of(200,400),java.util.Set.of(a.get(10,java.util.concurrent.TimeUnit.SECONDS),
                    b.get(10,java.util.concurrent.TimeUnit.SECONDS)));
            assertEquals(2,jdbc.queryForObject("SELECT COUNT(*) FROM meeting_participant",Integer.class));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void transferRevokesHostRightsAndBanSurvivesRejoin() throws Exception {
        var host = session("owner","Owner");
        var helper = session("helper","Helper");
        var member = session("member","Member");
        String room = create(host,"Group",null,4);
        var owner = meetings.join(room,null,host.userId,"localhost");
        var assistant = meetings.join(room,null,helper.userId,"localhost");
        var target = meetings.join(room,null,member.userId,"localhost");
        meetings.verifyTicket(assistant.getTicket());
        control(host,room,"cohost",assistant.getParticipantId(),true).andExpect(status().isOk());
        control(helper,room,"ban",target.getParticipantId(),true).andExpect(status().isForbidden());
        control(host,room,"pause",0,true).andExpect(status().isOk());
        var admission = meetings.verifyTicket(owner.getTicket());
        assertTrue(admission.interactionPaused());
        assertEquals(owner.getParticipantId(), admission.hostPid());
        control(host,room,"transfer",assistant.getParticipantId(),true).andExpect(status().isOk());
        control(host,room,"lock",0,true).andExpect(status().isForbidden());
        control(helper,room,"ban",target.getParticipantId(),true).andExpect(status().isOk());
        org.junit.jupiter.api.Assertions.assertThrows(com.txhy.meeting.security.ApiException.class, ()->meetings.verifyTicket(target.getTicket()));
        admission(member,room).andExpect(status().isForbidden());
        assertEquals(1,jdbc.queryForObject("SELECT COUNT(*) FROM media_revoke WHERE participant_id=?",Integer.class,target.getParticipantId()));
        var refreshed = meetings.verifyTicket(meetings.reissue(room,helper.userId).getTicket());
        assertEquals(assistant.getParticipantId(),refreshed.hostPid());
    }

    @Test
    void offlineHostKeepsShortGraceThenYieldsToCohostOnce() throws Exception {
        var host = session("coach", "Coach");
        var first = session("alice", "Alice");
        var helper = session("helper", "Helper");
        String room = create(host, "Study", null, 4);
        var owner = meetings.verifyTicket(meetings.join(room,null,host.userId,"localhost").getTicket());
        var early = meetings.verifyTicket(meetings.join(room,null,first.userId,"localhost").getTicket());
        var later = meetings.verifyTicket(meetings.join(room,null,helper.userId,"localhost").getTicket());
        for (var p : java.util.List.of(owner,early,later)) meetings.confirmConnected(room,p.pid(),p.gen());
        control(host,room,"cohost",later.pid(),true).andExpect(status().isOk());
        meetings.markDisconnected(room,owner.pid(),owner.gen());
        governance.handoverOffline();
        assertEquals(host.userId,meetings.getRoom(room).getHostId());
        jdbc.update("UPDATE meeting_participant SET disconnected_at=NOW()-INTERVAL 3 MINUTE WHERE id=?",owner.pid());
        governance.handoverOffline();
        governance.handoverOffline();
        assertEquals(helper.userId,meetings.getRoom(room).getHostId());
        control(host,room,"lock",0,true).andExpect(status().isForbidden());
        meetings.leave(later.pid(),helper.userId);
        assertEquals(first.userId,meetings.getRoom(room).getHostId());
    }

    @Test
    void visitorIsSingleUseRoomScopedMustWaitAndCannotReturnAfterLeave() throws Exception {
        var host = session("teacher","Teacher");
        String room = create(host,"Interview",null,4);
        String other = create(host,"Other",null,4);
        join(host,room,null);
        String passPath = "/api/meeting/" + room + "/guest-pass";
        mvc.perform(post(passPath).header("Authorization",bearer(host))).andExpect(status().isForbidden());
        control(host,room,"guests",0,true).andExpect(status().isOk());
        String pass = data(mvc.perform(post(passPath).header("Authorization",bearer(host))).andExpect(status().isOk()).andReturn()).asText();
        String body = "{\"room\":\"" + room + "\",\"pass\":\"" + pass + "\",\"name\":\"访客\"}";
        jdbc.update("UPDATE guest_pass SET expires_at=NOW()-INTERVAL 1 MINUTE WHERE pass_hash=SHA2(?,256)",pass);
        mvc.perform(post("/api/guest/redeem").contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isForbidden());
        jdbc.update("UPDATE guest_pass SET expires_at=NOW()+INTERVAL 15 MINUTE WHERE pass_hash=SHA2(?,256)",pass);
        JsonNode login = data(mvc.perform(post("/api/guest/redeem").contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isOk()).andReturn());
        mvc.perform(post("/api/guest/redeem").contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isForbidden());
        var guest = new Session(login.path("token").asText(),login.path("userId").asLong(),"guest");
        for (var url : java.util.List.of("/api/friends","/api/meeting/mine","/api/meeting/participants/"+room,"/api/meeting/room/"+other)) {
            mvc.perform(get(url).header("Authorization",bearer(guest))).andExpect(status().isForbidden());
        }
        admission(guest,other).andExpect(status().isForbidden());
        admission(guest,room).andExpect(status().is(428));
        control(host,room,"approve",guest.userId,true).andExpect(status().isOk());
        long id = data(admission(guest,room).andExpect(status().isOk()).andReturn()).path("participantId").asLong();
        control(host,room,"transfer",id,true).andExpect(status().isForbidden());
        mvc.perform(get("/api/meeting/room/"+room).header("Authorization",bearer(guest))).andExpect(status().isOk());
        meetings.leave(id,guest.userId);
        admission(guest,room).andExpect(status().isForbidden());
        mvc.perform(get("/api/meeting/room/"+room).header("Authorization",bearer(guest))).andExpect(status().isForbidden());
        String pass2 = data(mvc.perform(post(passPath).header("Authorization",bearer(host))).andExpect(status().isOk()).andReturn()).asText();
        control(host,room,"guests",0,false).andExpect(status().isOk());
        control(host,room,"guests",0,true).andExpect(status().isOk());
        mvc.perform(post("/api/guest/redeem").contentType(MediaType.APPLICATION_JSON).content(body.replace(pass,pass2)))
                .andExpect(status().isForbidden());
    }

    private record Session(String token, long userId, String username) {
    }
}
