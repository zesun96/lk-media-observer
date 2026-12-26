package main

import "testing"

func TestRedaction(t *testing.T) {
	r := convert([]byte(`{"msg":"resuming RTC session","roomID":"RM_s","participantID":"PA_s","ts":100.5,"token":"secret","participant":"identity"}`))
	if r["token"] != nil || r["participant"] != nil || r["kind"] != "resume_start" || r["at"] != int64(100500) {
		t.Fatal(r)
	}
	if convert([]byte(`{"msg":"unrelated","roomID":"a"}`)) != nil {
		t.Fatal("unexpected event")
	}
}
