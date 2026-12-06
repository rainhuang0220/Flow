package com.txhy.meeting;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.txhy.meeting.security.ApiException;
import com.txhy.meeting.service.FloorService;
import com.txhy.meeting.service.GrantPush;
import com.txhy.meeting.service.MediaGrants;
import com.txhy.meeting.service.SfuGateway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Hosted floor and screen grants. The SFU is a fake. These tests do not open WebRTC.
 */
@SpringBootTest
@ActiveProfiles("test")
@AutoConfigureMockMvc
@Import(FloorControlTest.GatewayConfig.class)
class FloorControlTest {
    static final RecordingSfu SFU = new RecordingSfu();

    @TestConfiguration
    static class GatewayConfig {
        @Bean
        @Primary
        SfuGateway sfuGateway() {
            return SFU;
        }
    }

    @Autowired MockMvc mvc;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @Autowired FloorService floor;
    @Autowired MediaGrants grants;

    @BeforeEach
    void reset() {
        SFU.reset();
        String catalog = jdbc.queryForObject("SELECT DATABASE()", String.class);
        if (!"flow_capstone_test".equals(catalog)) {
            throw new IllegalStateException("refusing to delete rows in catalog " + catalog);
        }
        jdbc.update("DELETE FROM media_grant");
        jdbc.update("DELETE FROM media_revoke");
        jdbc.update("DELETE FROM admission_ticket");
        jdbc.update("DELETE FROM audit_event");
        jdbc.update("DELETE FROM transcription");
        jdbc.update("DELETE FROM meeting_participant");
        jdbc.update("DELETE FROM meeting_room");
        jdbc.update("DELETE FROM `user`");
    }

    @Test
    void openRoomKeepsTheOldMeetingAndRejectsFloorChanges() throws Exception {
        Session host = session("ada");
        String room = create(host, null);
        mvc.perform(get("/api/meeting/room/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("open"));
        Joined joined = join(host, room);
        mvc.perform(post("/api/meeting/" + room + "/floor/hand").header("Authorization", bearer(host)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("当前会议不是主持模式"));
        mvc.perform(get("/api/meeting/" + room + "/floor").header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("open"))
                .andExpect(jsonPath("$.data.floorGen").value(0));
        assertTrue(joined.participantId > 0);
    }

    @Test
    void grantIsUniqueAndAMemberCannotGrant() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, "hosted");
        long hostPid = join(host, room).participantId;
        long boPid = join(bo, room).participantId;

        mvc.perform(post("/api/meeting/" + room + "/floor/grant").header("Authorization", bearer(bo))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"participantId\":" + boPid + "}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.message").value("只有主持人可以批准或撤销"));

        mvc.perform(post("/api/meeting/" + room + "/floor/hand").header("Authorization", bearer(bo)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.hands[0].participantId").value(boPid))
                .andExpect(jsonPath("$.data.you.handRaised").value(true));

        mvc.perform(post("/api/meeting/" + room + "/floor/grant").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"participantId\":" + boPid + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.floorParticipantId").value(boPid))
                .andExpect(jsonPath("$.data.floorGen").value(1))
                .andExpect(jsonPath("$.data.hands").isEmpty())
                .andExpect(jsonPath("$.data.mediaApplied").value(true));

        mvc.perform(post("/api/meeting/" + room + "/floor/grant").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"participantId\":" + boPid + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.floorGen").value(1));

        mvc.perform(post("/api/meeting/" + room + "/floor/grant").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"participantId\":" + hostPid + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.floorParticipantId").value(hostPid))
                .andExpect(jsonPath("$.data.floorGen").value(2));

        assertEquals(1, holders(room));
        assertEquals(hostPid, floorPid(room));
        assertTrue(SFU.floorGens.contains(1L));
        assertTrue(SFU.floorGens.contains(2L));
    }

    @Test
    void twoGrantsCannotLeaveTwoSpeakers() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        Session cy = session("cy");
        String room = create(host, "hosted");
        join(host, room);
        long boPid = join(bo, room).participantId;
        long cyPid = join(cy, room).participantId;

        CyclicBarrier barrier = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> one = pool.submit(() -> grantAfter(barrier, room, host.userId, boPid));
            Future<?> two = pool.submit(() -> grantAfter(barrier, room, host.userId, cyPid));
            one.get(10, TimeUnit.SECONDS);
            two.get(10, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        long pid = floorPid(room);
        assertTrue(pid == boPid || pid == cyPid);
        assertEquals(2L, floorGen(room));
        assertEquals(1, holders(room));
    }

    @Test
    void yieldTransfersOrKeepsTheHolderWhenTheTargetIsIllegal() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, "hosted");
        long hostPid = join(host, room).participantId;
        long boPid = join(bo, room).participantId;
        floor.grantFloor(room, host.userId, hostPid);

        ApiException bad = assertThrows(ApiException.class, () -> floor.yieldFloor(room, host.userId, 9_999_999L));
        assertEquals(400, bad.getStatus());
        assertEquals(hostPid, floorPid(room));

        ApiException stranger = assertThrows(ApiException.class, () -> floor.yieldFloor(room, bo.userId, hostPid));
        assertEquals(403, stranger.getStatus());

        floor.yieldFloor(room, host.userId, boPid);
        assertEquals(boPid, floorPid(room));
        assertEquals(2L, floorGen(room));

        floor.yieldFloor(room, bo.userId, null);
        assertNull(jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room));
        assertEquals(3L, floorGen(room));
    }

    @Test
    void screenGrantIsIndependentOfTheFloor() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, "hosted");
        long hostPid = join(host, room).participantId;
        long boPid = join(bo, room).participantId;
        floor.requestScreen(room, bo.userId);
        floor.grantFloor(room, host.userId, hostPid);
        floor.grantScreen(room, host.userId, boPid);
        assertEquals(hostPid, floorPid(room));
        assertEquals(boPid, screenPid(room));
        floor.revokeFloor(room, host.userId);
        assertNull(jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room));
        assertEquals(boPid, screenPid(room));
        assertEquals(1L, screenGen(room));
    }

    @Test
    void leaveDropsTheGrantAndDisconnectDoesNot() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, "hosted");
        join(host, room);
        Joined speaker = join(bo, room);
        floor.grantFloor(room, host.userId, speaker.participantId);

        MvcResult verified = mvc.perform(post("/internal/sfu/admissions/verify")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + speaker.ticket + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mode").value("hosted"))
                .andExpect(jsonPath("$.floorParticipantId").value(speaker.participantId))
                .andReturn();
        long gen = json.readTree(verified.getResponse().getContentAsString()).path("gen").asLong();
        mvc.perform(post("/internal/sfu/peers/disconnected")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + speaker.participantId + ",\"gen\":" + gen + "}"))
                .andExpect(status().isOk());
        assertEquals(speaker.participantId, floorPid(room));

        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(bo))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"participantId\":" + speaker.participantId + "}"))
                .andExpect(status().isOk());
        assertNull(jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room));
        assertTrue(floorGen(room) > 1);
    }

    @Test
    void hostLeavingDoesNotHandTheFloorToTheNextHost() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, "hosted");
        Joined hostJoin = join(host, room);
        long boPid = join(bo, room).participantId;
        floor.grantFloor(room, host.userId, hostJoin.participantId);
        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"participantId\":" + hostJoin.participantId + "}"))
                .andExpect(status().isOk());
        assertEquals(bo.userId, jdbc.queryForObject("SELECT host_id FROM meeting_room WHERE room_id = ?", Long.class, room));
        assertNull(jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room));
        assertNotEquals(boPid, floorPidOrZero(room));
    }

    @Test
    void endingTheRoomClearsBothGrants() throws Exception {
        Session host = session("ada");
        String room = create(host, "hosted");
        long hostPid = join(host, room).participantId;
        floor.grantFloor(room, host.userId, hostPid);
        floor.grantScreen(room, host.userId, hostPid);
        mvc.perform(post("/api/meeting/end/" + room).header("Authorization", bearer(host)))
                .andExpect(status().isOk());
        assertEquals(0, jdbc.queryForObject("SELECT status FROM meeting_room WHERE room_id = ?", Integer.class, room));
        assertNull(jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room));
        assertNull(jdbc.queryForObject("SELECT screen_pid FROM meeting_room WHERE room_id = ?", Long.class, room));
        mvc.perform(get("/api/meeting/" + room + "/floor").header("Authorization", bearer(host)))
                .andExpect(status().isForbidden());
    }

    @Test
    void aFailedPushIsRetriedAndAStalePushIsFinished() throws Exception {
        Session host = session("ada");
        String room = create(host, "hosted");
        long hostPid = join(host, room).participantId;
        SFU.result = GrantPush.FAILED;
        floor.grantFloor(room, host.userId, hostPid);
        assertFalse(grants.synced(room));
        SFU.result = GrantPush.APPLIED;
        assertEquals(1, grants.retryOnce());
        assertTrue(grants.synced(room));

        SFU.result = GrantPush.STALE;
        floor.revokeFloor(room, host.userId);
        assertTrue(grants.synced(room));
        assertEquals(0, jdbc.queryForObject(
                "SELECT COUNT(*) FROM media_grant WHERE room_code = ? AND done_at IS NULL", Integer.class, room));
    }

    @Test
    void repeatedHandRaiseDoesNotMoveTheGeneration() throws Exception {
        Session host = session("ada");
        String room = create(host, "hosted");
        join(host, room);
        floor.raiseHand(room, host.userId);
        String first = jdbc.queryForObject(
                "SELECT hand_raised_at FROM meeting_participant p JOIN meeting_room r ON r.id = p.room_id WHERE r.room_id = ?",
                String.class, room);
        floor.raiseHand(room, host.userId);
        String second = jdbc.queryForObject(
                "SELECT hand_raised_at FROM meeting_participant p JOIN meeting_room r ON r.id = p.room_id WHERE r.room_id = ?",
                String.class, room);
        assertEquals(first, second);
        assertEquals(0L, floorGen(room));
    }

    private void grantAfter(CyclicBarrier barrier, String room, long userId, long pid) {
        try {
            barrier.await(5, TimeUnit.SECONDS);
            floor.grantFloor(room, userId, pid);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private Session session(String username) throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\",\"displayName\":\"" + username + "\"}"))
                .andExpect(status().isOk());
        MvcResult result = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"" + username + "\",\"password\":\"correct-horse\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode data = json.readTree(result.getResponse().getContentAsString()).path("data");
        return new Session(data.path("token").asText(), data.path("userId").asLong());
    }

    private String create(Session host, String mode) throws Exception {
        String body = mode == null
                ? "{\"roomName\":\"lecture\",\"maxParticipants\":8}"
                : "{\"roomName\":\"lecture\",\"maxParticipants\":8,\"mode\":\"" + mode + "\"}";
        MvcResult result = mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isOk())
                .andReturn();
        return json.readTree(result.getResponse().getContentAsString()).path("data").path("roomId").asText();
    }

    private Joined join(Session user, String room) throws Exception {
        MvcResult result = mvc.perform(post("/api/meeting/join").header("Authorization", bearer(user))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode data = json.readTree(result.getResponse().getContentAsString()).path("data");
        return new Joined(data.path("participantId").asLong(), data.path("ticket").asText());
    }

    private long floorPid(String room) {
        Long value = jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room);
        if (value == null) {
            throw new AssertionError("no floor holder");
        }
        return value;
    }

    private long floorPidOrZero(String room) {
        Long value = jdbc.queryForObject("SELECT floor_pid FROM meeting_room WHERE room_id = ?", Long.class, room);
        return value == null ? 0 : value;
    }

    private long floorGen(String room) {
        return jdbc.queryForObject("SELECT floor_gen FROM meeting_room WHERE room_id = ?", Long.class, room);
    }

    private long screenPid(String room) {
        return jdbc.queryForObject("SELECT screen_pid FROM meeting_room WHERE room_id = ?", Long.class, room);
    }

    private long screenGen(String room) {
        return jdbc.queryForObject("SELECT screen_gen FROM meeting_room WHERE room_id = ?", Long.class, room);
    }

    private int holders(String room) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_room WHERE room_id = ? AND floor_pid IS NOT NULL", Integer.class, room);
        return count == null ? 0 : count;
    }

    private static String bearer(Session session) {
        return "Bearer " + session.token;
    }

    private record Session(String token, long userId) {
    }

    private record Joined(long participantId, String ticket) {
    }

    static final class RecordingSfu implements SfuGateway {
        volatile GrantPush result = GrantPush.APPLIED;
        final List<Long> floorGens = new ArrayList<>();

        void reset() {
            result = GrantPush.APPLIED;
            synchronized (floorGens) {
                floorGens.clear();
            }
        }

        @Override
        public SfuSnapshot probeRoom(String roomCode) {
            return SfuSnapshot.of(0);
        }

        @Override
        public boolean closeRoom(String roomCode) {
            return true;
        }

        @Override
        public boolean dropParticipant(String roomCode, long participantId, long generation) {
            return true;
        }

        @Override
        public synchronized GrantPush pushGrant(String roomCode, String mode, Long floorPid, long floorGen,
                                                Long screenPid, long screenGen) {
            floorGens.add(floorGen);
            return result;
        }

        @Override
        public SfuHealth ping() {
            return new SfuHealth(true, 0, 0);
        }
    }
}
