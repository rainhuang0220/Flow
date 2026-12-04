package com.txhy.meeting.model.dto;

import lombok.AllArgsConstructor;
import lombok.Data;

@Data
@AllArgsConstructor
public class PublicClientConfig {
    private String publicBaseUrl;
    /** Browsers only expose microphone and camera on HTTPS, or on localhost. */
    private boolean secureContextRequired;
}
