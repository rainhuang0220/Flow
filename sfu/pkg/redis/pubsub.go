package redis

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"

	"github.com/redis/go-redis/v9"
	"github.com/txhy/sfu/pkg/logger"
)

type PubSub struct {
	client *redis.Client
	ctx    context.Context
	subs   map[string]*redis.PubSub
	handlers map[string]MessageHandler
	mu     sync.RWMutex
}

type MessageHandler func(channel string, msg []byte)

func NewClient(host, port, password string, db int) (*Client, error) {
	client := redis.NewClient(&redis.Options{
		Addr:     fmt.Sprintf("%s:%s", host, port),
		Password: password,
		DB:       db,
	})

	ctx := context.Background()
	if err := client.Ping(ctx).Err(); err != nil {
		return nil, fmt.Errorf("redis connection failed: %w", err)
	}

	logger.Info("Redis connected to %s:%s", host, port)
	return &Client{client: client, ctx: ctx}, nil
}

type Client struct {
	client *redis.Client
	ctx    context.Context
}

func (c *Client) Publish(channel string, msg interface{}) error {
	data, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	return c.client.Publish(c.ctx, channel, data).Err()
}

func (c *Client) Subscribe(channel string, handler MessageHandler) error {
	pubsub := c.client.Subscribe(c.ctx, channel)

	go func() {
		ch := pubsub.Channel()
		for msg := range ch {
			handler(msg.Channel, []byte(msg.Payload))
		}
	}()

	return nil
}

func (c *Client) Set(key string, value interface{}) error {
	data, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return c.client.Set(c.ctx, key, data, 0).Err()
}

func (c *Client) Get(key string, dest interface{}) error {
	data, err := c.client.Get(c.ctx, key).Bytes()
	if err != nil {
		return err
	}
	return json.Unmarshal(data, dest)
}

func (c *Client) Delete(key string) error {
	return c.client.Del(c.ctx, key).Err()
}

func (c *Client) Close() error {
	return c.client.Close()
}
