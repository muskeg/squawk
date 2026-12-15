package adsb

import (
	"context"
	"log"
	"net"
	"time"

	"github.com/muskeg/squawk/internal/store"
)

func Ingest(ctx context.Context, address string, tracker *Tracker, st *store.Store) {
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		conn, err := net.DialTimeout("tcp", address, 10*time.Second)
		if err != nil {
			log.Printf("BEAST connect failed: %v; retrying", err)
			wait(ctx, 5*time.Second)
			continue
		}
		log.Printf("Connected to BEAST feed %s", address)
		tracker.SetFeedConnected(true)
		readBeast(ctx, conn, tracker, st)
		tracker.SetFeedConnected(false)
		_ = conn.Close()
		log.Printf("BEAST connection closed; retrying")
		wait(ctx, 5*time.Second)
	}
}

func readBeast(ctx context.Context, conn net.Conn, tracker *Tracker, st *store.Store) {
	buffer := make([]byte, 64*1024)
	pending := make([]byte, 0, 256)

	for {
		select {
		case <-ctx.Done():
			return
		default:
		}
		_ = conn.SetReadDeadline(time.Now().Add(30 * time.Second))
		n, err := conn.Read(buffer)
		if err != nil {
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			return
		}
		pending = append(pending, buffer[:n]...)
		pending = consumeBeast(pending, tracker, st)
	}
}

func consumeBeast(pending []byte, tracker *Tracker, st *store.Store) []byte {
	for {
		start := 0
		for start < len(pending) && pending[start] != 0x1a {
			start++
		}
		if start > 0 {
			pending = pending[start:]
		}
		if len(pending) < 2 {
			return pending
		}

		messageLength := beastMessageLength(pending[1])
		if messageLength == 0 {
			pending = pending[1:]
			continue
		}

		frame, consumed, complete, resync := readBeastFrame(pending)
		if resync {
			pending = pending[consumed:]
			continue
		}
		if !complete {
			return pending
		}
		tracker.NoteFeedFrame()
		tracker.ProcessWithSignal(
			frame[7:7+messageLength],
			frame[6],
			messageLength == 14,
			st,
		)
		pending = pending[consumed:]
	}
}

func beastMessageLength(messageType byte) int {
	switch messageType {
	case 0x31:
		return 2
	case 0x32:
		return 7
	case 0x33:
		return 14
	default:
		return 0
	}
}

func readBeastFrame(pending []byte) (frame []byte, consumed int, complete bool, resync bool) {
	messageLength := beastMessageLength(pending[1])
	needed := 7 + messageLength
	frame = make([]byte, 0, needed)
	rawIndex := 2
	for len(frame) < needed {
		if rawIndex >= len(pending) {
			return nil, 0, false, false
		}
		value := pending[rawIndex]
		if value != 0x1a {
			frame = append(frame, value)
			rawIndex++
			continue
		}
		if rawIndex+1 >= len(pending) {
			return nil, 0, false, false
		}
		if pending[rawIndex+1] == 0x1a {
			frame = append(frame, 0x1a)
			rawIndex += 2
			continue
		}
		return nil, rawIndex, false, true
	}
	return frame, rawIndex, true, false
}

func wait(ctx context.Context, duration time.Duration) {
	select {
	case <-ctx.Done():
	case <-time.After(duration):
	}
}
