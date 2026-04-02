package com.txhy.meeting;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class TxhyMeetingApplication {
    public static void main(String[] args) {
        SpringApplication.run(TxhyMeetingApplication.class, args);
    }
}
