package com.txhy.meeting.controller;

import com.txhy.meeting.config.ClientNetworkSettings;
import com.txhy.meeting.model.dto.ApiResponse;
import com.txhy.meeting.model.dto.IceConfigView;
import com.txhy.meeting.model.dto.PublicClientConfig;
import com.txhy.meeting.security.CurrentUser;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ClientConfigController {
    private final ClientNetworkSettings network;

    public ClientConfigController(ClientNetworkSettings network) {
        this.network = network;
    }

    @GetMapping("/api/config/public")
    public ResponseEntity<ApiResponse<PublicClientConfig>> publicConfig() {
        return ResponseEntity.ok(ApiResponse.success(network.publicConfig()));
    }

    @GetMapping("/api/meeting/ice")
    public ResponseEntity<ApiResponse<IceConfigView>> ice() {
        return ResponseEntity.ok(ApiResponse.success(network.iceFor(CurrentUser.require().userId())));
    }
}
