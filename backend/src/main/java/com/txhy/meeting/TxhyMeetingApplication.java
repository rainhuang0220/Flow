package com.txhy.meeting;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.data.redis.RedisAutoConfiguration;
import org.springframework.boot.autoconfigure.security.servlet.UserDetailsServiceAutoConfiguration;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication(exclude = {
        RedisAutoConfiguration.class,
        UserDetailsServiceAutoConfiguration.class
})
@EnableScheduling
public class TxhyMeetingApplication {
    public static void main(String[] args) {
        SpringApplication.run(TxhyMeetingApplication.class, args);
    }
}
