package com.txhy.meeting.service;

import lombok.Data;

import java.time.Instant;

@Data
public class ReconcileReport {
    private Instant ranAt;
    private int checked;
    private int ended;
    private int skippedUnreachable;
    private int skippedYoungOrActive;
    private int skippedGrace;
    private int drift;
}
