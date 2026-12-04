package admission

import (
	"strings"
	"testing"
	"time"
)

const vectorSecret = "test-admission-secret-do-not-use-0123456789"
const vectorToken = "v1.eyJleHAiOjE4OTM0NTYwMDAsImp0aSI6IjAxMjM0NTY3ODlhYmNkZWYwMTIzNDU2Nzg5YWJjZGVmIiwibmFtZSI6IkFkYSIsInBpZCI6Nywicm9vbSI6IjEyMzQ1Njc4OSIsInVpZCI6M30.2Me7McMhuOHr1caNkS7LvsmPMEsUQO2veBjwi4-SEz4"

func TestVectorMatchesJava(t *testing.T) {
	got, err := Sign(vectorSecret, Claims{
		Exp:  1893456000,
		JTI:  "0123456789abcdef0123456789abcdef",
		Name: "Ada",
		PID:  7,
		Room: "123456789",
		UID:  3,
	})
	if err != nil {
		t.Fatal(err)
	}
	if got != vectorToken {
		t.Fatalf("token mismatch\n got %s\nwant %s", got, vectorToken)
	}
	c, err := Parse(vectorSecret, vectorToken)
	if err != nil {
		t.Fatal(err)
	}
	if c.Room != "123456789" || c.Name != "Ada" || c.UID != 3 || c.PID != 7 {
		t.Fatalf("claims = %+v", c)
	}
}

func TestMemoryRejectsEndedRoomWithFreshSignature(t *testing.T) {
	mem := NewMemory()
	mem.End("123456789")
	ticket, err := Sign(vectorSecret, Claims{
		Exp:  time.Now().Add(time.Minute).Unix(),
		JTI:  "abcdef0123456789abcdef0123456789",
		Name: "Ada",
		PID:  7,
		Room: "123456789",
		UID:  3,
	})
	if err != nil {
		t.Fatal(err)
	}
	claims, err := Parse(vectorSecret, ticket)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := mem.Verify(t.Context(), ticket, claims); err != ErrEnded {
		t.Fatalf("verify err = %v, want ended", err)
	}
}

func TestChineseNicknameUsesRunesNotBytes(t *testing.T) {
	name := strings.Repeat("会", 40) // 40 code points, 120 bytes
	ticket, err := Sign(vectorSecret, Claims{
		Exp:  1893456000,
		JTI:  "0123456789abcdef0123456789abcdef",
		Name: name,
		PID:  7,
		Room: "123456789",
		UID:  3,
	})
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := Parse(vectorSecret, ticket)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Name != name {
		t.Fatalf("name = %q", parsed.Name)
	}
	tooLong := strings.Repeat("会", 101)
	if _, err := Sign(vectorSecret, Claims{
		Exp:  1893456000,
		JTI:  "0123456789abcdef0123456789abcdef",
		Name: tooLong,
		PID:  7,
		Room: "123456789",
		UID:  3,
	}); err != ErrTicket {
		t.Fatalf("err = %v, want invalid ticket", err)
	}
}

func TestBadSignatureRejected(t *testing.T) {
	if _, err := Parse(vectorSecret, vectorToken+"x"); err != ErrTicket {
		t.Fatalf("err = %v", err)
	}
}
