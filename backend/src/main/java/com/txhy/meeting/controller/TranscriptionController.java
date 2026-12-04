package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.entity.TranscriptionEntity;
import com.txhy.meeting.security.CurrentUser;
import com.txhy.meeting.service.MeetingService;
import com.txhy.meeting.service.TranscriptionService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/transcription")
public class TranscriptionController {
    private final TranscriptionService transcriptionService;
    private final MeetingService meetingService;

    public TranscriptionController(TranscriptionService transcriptionService, MeetingService meetingService) {
        this.transcriptionService = transcriptionService;
        this.meetingService = meetingService;
    }

    @GetMapping("/room/{roomId}")
    public ResponseEntity<ApiResponse<List<TranscriptionEntity>>> getTranscriptions(@PathVariable Long roomId) {
        meetingService.assertCanRead(roomId, CurrentUser.require().userId());
        return ResponseEntity.ok(ApiResponse.success(transcriptionService.getTranscriptions(roomId)));
    }
}
