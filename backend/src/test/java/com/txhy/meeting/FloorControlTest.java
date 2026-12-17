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

    private long connectNotesPeer(String room, Joined peer) throws Exception {
        MvcResult verified = mvc.perform(post("/internal/sfu/admissions/verify")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(java.util.Map.of("ticket", peer.ticket))))
                .andExpect(status().isOk()).andReturn();
        long gen = json.readTree(verified.getResponse().getContentAsString()).path("gen").asLong();
        mvc.perform(post("/internal/sfu/peers/connected")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(java.util.Map.of("room", room, "pid", peer.participantId, "gen", gen))))
                .andExpect(status().isOk());
        return gen;
    }

    private int noteOwnerStatus(String room, Joined peer, long gen) throws Exception {
        return mvc.perform(post("/internal/sfu/notes/owner")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(java.util.Map.of("room", room, "pid", peer.participantId, "gen", gen))))
                .andReturn().getResponse().getStatus();
    }

    @Test
    void transcriptOwnershipFollowsHandoffWithoutRejoining() throws Exception {
        Session host = session("ada");
        Session member = session("bo");
        String room = create(host, "hosted");
        Joined first = join(host, room);
        Joined next = join(member, room);
        long oldGen = connectNotesPeer(room, first);
        long nextGen = connectNotesPeer(room, next);
        assertEquals(204, noteOwnerStatus(room, first, oldGen));
        assertEquals(403, noteOwnerStatus(room, next, nextGen));
        assertEquals(403, noteOwnerStatus(room, first, oldGen + 1));
        mvc.perform(post("/api/meeting/leave").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(java.util.Map.of("participantId", first.participantId))))
                .andExpect(status().isOk());
        assertEquals(403, noteOwnerStatus(room, first, oldGen));
        assertEquals(204, noteOwnerStatus(room, next, nextGen));
        assertEquals(403, noteOwnerStatus(room + "x", next, nextGen));
    }

    @Test
    void openRoomOnlyAuthorizesTheConnectedHostForNotes() throws Exception {
        Session host = session("ada");
        Session member = session("bo");
        String room = create(host, null);
        Joined first = join(host, room);
        Joined next = join(member, room);
        long owner = connectNotesPeer(room, first);
        long guest = connectNotesPeer(room, next);
        assertEquals(204, noteOwnerStatus(room, first, owner));
        assertEquals(403, noteOwnerStatus(room, first, owner + 1));
        assertEquals(403, noteOwnerStatus(room, next, guest));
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
    void popupStyleIsRoomOwnedAndDoesNotChangeMediaGenerations() throws Exception {
        Session host = session("ada");
        Session member = session("bo");
        Session late = session("cy");
        String room = create(host, "open");
        join(host, room);
        join(member, room);
        String path = "/api/meeting/" + room;
        mvc.perform(get(path + "/floor").header("Authorization", bearer(member)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicPopupStyle").value("rail"))
                .andExpect(jsonPath("$.data.publicPopupGen").value(0));
        mvc.perform(post(path + "/public-popup-style").header("Authorization", bearer(member))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"style\":\"glass\"}"))
                .andExpect(status().isForbidden());
        mvc.perform(post(path + "/public-popup-style").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"style\":\"invalid\"}"))
                .andExpect(status().isBadRequest());
        mvc.perform(post(path + "/public-popup-style").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"style\":\"caption\"}"))
                .andExpect(status().isBadRequest());
        int pushesBefore = SFU.floorGens.size();
        mvc.perform(post(path + "/public-popup-style").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"style\":\"glass\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicPopupStyle").value("glass"))
                .andExpect(jsonPath("$.data.publicPopupGen").value(1))
                .andExpect(jsonPath("$.data.floorGen").value(0))
                .andExpect(jsonPath("$.data.screenGen").value(0));
        assertEquals(pushesBefore + 1, SFU.floorGens.size());
        mvc.perform(get(path + "/floor").header("Authorization", bearer(member)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicPopupStyle").value("glass"));
        join(late, room);
        mvc.perform(get(path + "/floor").header("Authorization", bearer(late)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicPopupStyle").value("glass"))
                .andExpect(jsonPath("$.data.you.host").value(false));
        mvc.perform(post(path + "/public-popup-style").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"style\":\"glass\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicPopupGen").value(1));
        jdbc.update("UPDATE meeting_room SET public_popup_style = 'caption', public_popup_gen = 2 WHERE room_id = ?", room);
        mvc.perform(get(path + "/floor").header("Authorization", bearer(member)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.publicPopupStyle").value("rail"))
                .andExpect(jsonPath("$.data.publicPopupGen").value(2));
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
        assertEquals("hosted", jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room));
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
    void theHostCanSwitchModeWithoutOpeningMicrophones() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, null);
        long hostPid = join(host, room).participantId;
        long boPid = join(bo, room).participantId;

        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(bo))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"hosted\"}"))
                .andExpect(status().isForbidden());

        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"mode\":\"hosted\",\"screenParticipantId\":" + boPid + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("hosted"))
                .andExpect(jsonPath("$.data.modeGen").value(1))
                .andExpect(jsonPath("$.data.floorParticipantId").value(hostPid))
                .andExpect(jsonPath("$.data.screenParticipantId").value(boPid))
                .andExpect(jsonPath("$.data.floorGen").value(1))
                .andExpect(jsonPath("$.data.mediaApplied").value(true));
        assertEquals("hosted", SFU.lastMode);
        assertEquals(hostPid, SFU.lastFloor);
        assertEquals(boPid, SFU.lastScreen);

        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"hosted\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.modeGen").value(1));

        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"open\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("open"))
                .andExpect(jsonPath("$.data.modeGen").value(2))
                .andExpect(jsonPath("$.data.floorParticipantId").value(hostPid));
        assertEquals("open", SFU.lastMode);
        assertEquals(room, jdbc.queryForObject("SELECT room_id FROM meeting_room WHERE room_id = ?", String.class, room));
    }

    @Test
    void aFailedSwitchIsNotAnAppliedPolicy() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, null);
        long hostPid = join(host, room).participantId;
        join(bo, room);
        SFU.result = GrantPush.FAILED;

        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"hosted\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("hosted"))
                .andExpect(jsonPath("$.data.modeGen").value(1))
                .andExpect(jsonPath("$.data.floorGen").value(1))
                .andExpect(jsonPath("$.data.screenGen").value(1))
                .andExpect(jsonPath("$.data.floorParticipantId").value(hostPid))
                .andExpect(jsonPath("$.data.mediaApplied").value(false));
        assertEquals("hosted", jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room));
        assertFalse(grants.synced(room));
        mvc.perform(get("/api/meeting/" + room + "/floor").header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("hosted"))
                .andExpect(jsonPath("$.data.mediaApplied").value(false));

        SFU.result = GrantPush.APPLIED;
        assertEquals(1, grants.retryOnce());
        mvc.perform(get("/api/meeting/" + room + "/floor").header("Authorization", bearer(host)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mediaApplied").value(true))
                .andExpect(jsonPath("$.data.mode").value("hosted"));
        assertEquals("hosted", SFU.lastMode);
        assertEquals(hostPid, SFU.lastFloor);
    }

    @Test
    void reconnectAfterDisconnectStillCarriesTheHostedFloor() throws Exception {
        Session host = session("ada");
        Session bo = session("bo");
        String room = create(host, null);
        Joined hostJoin = join(host, room);
        long hostPid = hostJoin.participantId;
        join(bo, room);
        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"hosted\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mediaApplied").value(true));

        MvcResult verified = mvc.perform(post("/internal/sfu/admissions/verify")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + hostJoin.ticket + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        long gen = json.readTree(verified.getResponse().getContentAsString()).path("gen").asLong();
        mvc.perform(post("/internal/sfu/peers/disconnected")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"room\":\"" + room + "\",\"pid\":" + hostPid + ",\"gen\":" + gen + "}"))
                .andExpect(status().isOk());

        assertEquals("hosted", jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room));
        assertEquals(hostPid, floorPid(room));
        assertEquals(1L, jdbc.queryForObject(
                "SELECT mode_gen FROM meeting_room WHERE room_id = ?", Long.class, room));

        MvcResult reissued = mvc.perform(post("/api/meeting/ticket").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String ticket = json.readTree(reissued.getResponse().getContentAsString()).path("data").path("ticket").asText();
        mvc.perform(post("/internal/sfu/admissions/verify")
                        .header("X-Flow-Internal", "test-internal-token-do-not-use")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"ticket\":\"" + ticket + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mode").value("hosted"))
                .andExpect(jsonPath("$.floorParticipantId").value(hostPid))
                .andExpect(jsonPath("$.floorGen").value(1))
                .andExpect(jsonPath("$.screenGen").value(1));
        mvc.perform(get("/api/meeting/" + room + "/floor").header("Authorization", bearer(bo)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("hosted"))
                .andExpect(jsonPath("$.data.floorParticipantId").value(hostPid))
                .andExpect(jsonPath("$.data.you.holdsFloor").value(false));
    }

    @Test
    void openCreateAndJoinStayInsideTheVerifiedCap() throws Exception {
        Session host = session("ada");
        for (String body : new String[]{
                "{\"roomName\":\"too-big\",\"maxParticipants\":51}",
                "{\"roomName\":\"too-small\",\"maxParticipants\":1}",
                "{\"roomName\":\"bad-mode\",\"maxParticipants\":8,\"mode\":\"lecture\"}",
                "{\"roomName\":\"hosted-over-config\",\"maxParticipants\":51,\"mode\":\"hosted\"}"}) {
            mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                            .contentType(MediaType.APPLICATION_JSON).content(body))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.message").value("参数不合法"));
        }

        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"open-over-verified\",\"maxParticipants\":50,\"mode\":\"open\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("自由讨论已验证的人数上限是 20"));
        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"open-twenty\",\"maxParticipants\":20,\"mode\":\"open\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.maxParticipants").value(20))
                .andExpect(jsonPath("$.data.mode").value("open"));
        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"open-default\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.maxParticipants").value(20))
                .andExpect(jsonPath("$.data.mode").value("open"));
        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"hosted-fifty\",\"maxParticipants\":50,\"mode\":\"hosted\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.maxParticipants").value(50))
                .andExpect(jsonPath("$.data.mode").value("hosted"));
        mvc.perform(post("/api/meeting/create").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomName\":\"hosted-default\",\"mode\":\"hosted\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.maxParticipants").value(50))
                .andExpect(jsonPath("$.data.mode").value("hosted"));

        Session bo = session("bo");
        Session cy = session("cy");
        for (String mode : new String[]{"open", "hosted"}) {
            String room = create(host, mode, 2);
            join(host, room);
            join(bo, room);
            mvc.perform(post("/api/meeting/join").header("Authorization", bearer(cy))
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"roomId\":\"" + room + "\"}"))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.message").value("会议室人数已满"));
        }

        String room = create(host, "hosted", 25);
        join(host, room);
        for (int i = 0; i < 19; i++) {
            join(session("t" + i), room);
        }
        assertEquals(20, jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_participant p JOIN meeting_room r ON r.id = p.room_id "
                        + "WHERE r.room_id = ? AND p.leave_time IS NULL",
                Integer.class, room));
        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"open\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("open"))
                .andExpect(jsonPath("$.data.modeGen").value(1));
        join(host, room);
        Session extra = session("extra");
        mvc.perform(post("/api/meeting/join").header("Authorization", bearer(extra))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"roomId\":\"" + room + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("自由讨论已验证的人数上限是 20"));
        assertEquals("open", jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room));
        assertEquals(25, jdbc.queryForObject(
                "SELECT max_participants FROM meeting_room WHERE room_id = ?", Integer.class, room).intValue());
        mvc.perform(post("/api/meeting/" + room + "/mode").header("Authorization", bearer(host))
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"hosted\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.mode").value("hosted"));
        join(extra, room);
        assertEquals(21, jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_participant p JOIN meeting_room r ON r.id = p.room_id "
                        + "WHERE r.room_id = ? AND p.leave_time IS NULL",
                Integer.class, room));
    }

    @Test
    void aLargeRoomCannotReturnToOpen() throws Exception {
        Session host = session("ada");
        String room = create(host, "hosted", 25);
        join(host, room);
        for (int i = 0; i < 20; i++) {
            Session guest = session("g" + i);
            join(guest, room);
        }
        ApiException denied = assertThrows(ApiException.class,
                () -> floor.switchMode(room, host.userId, "open", null, null));
        assertEquals(409, denied.getStatus());
        assertEquals("hosted", jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room));
        assertEquals(0L, jdbc.queryForObject(
                "SELECT mode_gen FROM meeting_room WHERE room_id = ?", Long.class, room));
    }

    @Test
    void oppositeModeSwitchesLeaveOneMode() throws Exception {
        Session host = session("ada");
        String room = create(host, null);
        join(host, room);
        CyclicBarrier barrier = new CyclicBarrier(2);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> open = pool.submit(() -> switchAfter(barrier, room, host.userId, "open"));
            Future<?> hosted = pool.submit(() -> switchAfter(barrier, room, host.userId, "hosted"));
            open.get(10, TimeUnit.SECONDS);
            hosted.get(10, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
        String mode = jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room);
        long gen = jdbc.queryForObject(
                "SELECT mode_gen FROM meeting_room WHERE room_id = ?", Long.class, room);
        assertTrue("open".equals(mode) || "hosted".equals(mode));
        assertTrue(gen == 1 || gen == 2);
        assertEquals(1, jdbc.queryForObject(
                "SELECT COUNT(*) FROM meeting_room WHERE room_id = ?", Integer.class, room).intValue());
    }

    @Test
    void aBadSwitchTargetDoesNotChangeTheMode() {
        Session host;
        String room;
        try {
            host = session("ada");
            room = create(host, null);
            join(host, room);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        ApiException bad = assertThrows(ApiException.class,
                () -> floor.switchMode(room, host.userId, "hosted", 9_999_999L, null));
        assertEquals(400, bad.getStatus());
        assertEquals("open", jdbc.queryForObject(
                "SELECT meeting_mode FROM meeting_room WHERE room_id = ?", String.class, room));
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

    private void switchAfter(CyclicBarrier barrier, String room, long userId, String mode) {
        try {
            barrier.await(5, TimeUnit.SECONDS);
            floor.switchMode(room, userId, mode, null, null);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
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
        return create(host, mode, 8);
    }

    private String create(Session host, String mode, int max) throws Exception {
        String body = mode == null
                ? "{\"roomName\":\"lecture\",\"maxParticipants\":" + max + "}"
                : "{\"roomName\":\"lecture\",\"maxParticipants\":" + max + ",\"mode\":\"" + mode + "\"}";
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
        volatile String lastMode = "";
        volatile long lastFloor;
        volatile long lastScreen;
        final List<Long> floorGens = new ArrayList<>();

        void reset() {
            result = GrantPush.APPLIED;
            lastMode = "";
            lastFloor = 0;
            lastScreen = 0;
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
            lastMode = mode;
            lastFloor = floorPid == null ? 0 : floorPid;
            lastScreen = screenPid == null ? 0 : screenPid;
            return result;
        }

        @Override
        public SfuHealth ping() {
            return new SfuHealth(true, 0, 0);
        }
    }
}
