package logger

import (
	"fmt"
	"os"
	"time"
)

type Level int

const (
	DEBUG Level = iota
	INFO
	WARN
	ERROR
)

var (
	logger Logger = &defaultLogger{level: INFO}
	levelNames        = map[Level]string{DEBUG: "DEBUG", INFO: "INFO", WARN: "WARN", ERROR: "ERROR"}
)

type Logger interface {
	Debug(format string, args ...interface{})
	Info(format string, args ...interface{})
	Warn(format string, args ...interface{})
	Error(format string, args ...interface{})
}

type defaultLogger struct {
	level Level
}

func SetLevel(level Level) {
	logger = &defaultLogger{level: level}
}

func (l *defaultLogger) format(level Level, format string, args ...interface{}) string {
	timestamp := time.Now().Format("2006-01-02 15:04:05.000")
	levelStr := levelNames[level]
	message := fmt.Sprintf(format, args...)
	return fmt.Sprintf("[%s] [%s] %s", timestamp, levelStr, message)
}

func (l *defaultLogger) Debug(format string, args ...interface{}) {
	if l.level <= DEBUG {
		os.Stdout.Write([]byte(l.format(DEBUG, format, args...) + "\n"))
	}
}

func (l *defaultLogger) Info(format string, args ...interface{}) {
	if l.level <= INFO {
		os.Stdout.Write([]byte(l.format(INFO, format, args...) + "\n"))
	}
}

func (l *defaultLogger) Warn(format string, args ...interface{}) {
	if l.level <= WARN {
		os.Stdout.Write([]byte(l.format(WARN, format, args...) + "\n"))
	}
}

func (l *defaultLogger) Error(format string, args ...interface{}) {
	if l.level <= ERROR {
		os.Stderr.Write([]byte(l.format(ERROR, format, args...) + "\n"))
	}
}

func Debug(format string, args ...interface{}) { logger.Debug(format, args...) }
func Info(format string, args ...interface{})  { logger.Info(format, args...) }
func Warn(format string, args ...interface{})  { logger.Warn(format, args...) }
func Error(format string, args ...interface{}) { logger.Error(format, args...) }
