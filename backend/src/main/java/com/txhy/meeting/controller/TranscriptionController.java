package com.txhy.meeting.controller;

import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.entity.TranscriptionEntity;
import com.txhy.meeting.service.TranscriptionService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/transcription")
public class TranscriptionController {

    @Autowired
    private TranscriptionService transcriptionService;

    @GetMapping("/room/{roomId}")
    public ApiResponse<List<TranscriptionEntity>> getTranscriptions(@PathVariable Long roomId) {
        List<TranscriptionEntity> transcriptions = transcriptionService.getTranscriptions(roomId);
        return ApiResponse.success(transcriptions);
    }
}
