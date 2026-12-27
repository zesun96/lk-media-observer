package store

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestClickHouseScan(t *testing.T) {
	placeholders := regexp.MustCompile(`\{(\w+):\w+\}`)
	want := map[string]string{"a": "1000", "b": "11000", "room": "RM", "focus": "PA", "step": "5000"}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Query()
		sql := p.Get("query")
		if strings.HasPrefix(sql, "CREATE TABLE") || strings.HasPrefix(sql, "ALTER TABLE") {
			return
		}
		for _, m := range placeholders.FindAllStringSubmatch(sql, -1) {
			if value, ok := want[m[1]]; !ok || p.Get("param_"+m[1]) != value {
				t.Errorf("missing or incorrect parameter %s", m[1])
			}
		}
		if !strings.Contains(sql, "room={room:String}") || !strings.Contains(sql, " FINAL ") {
			t.Errorf("missing room filter or deduplication")
		}
		switch {
		case strings.Contains(sql, "lastPublisher"):
			if !strings.Contains(sql, "at<{a:Int64}") {
				t.Error("missing previous metadata window")
			}
			fmt.Fprintln(w, `{"lastAt":900,"peer":"PA","peerName":"Guest"}`)
		case strings.Contains(sql, "intDiv("):
			if !strings.Contains(sql, "peer={focus:String}") || !strings.Contains(sql, "{step:Int64}") {
				t.Error("missing bucket filter")
			}
			fmt.Fprintln(w, `{"lastAt":5000,"observations":2,"bytes":900}`)
		case strings.Contains(sql, "kind!='sample'"):
			fmt.Fprintln(w, `{"at":4000,"kind":"connected","peer":"PA"}`)
		default:
			fmt.Fprintln(w, `{"firstAt":2000,"lastAt":7500,"observations":2,"bytes":900,"layers":"{}"}`)
		}
	}))
	defer api.Close()
	db, err := OpenClickHouse(t.Context(), api.URL, "default", "")
	if err != nil {
		t.Fatal(err)
	}
	var rows []Record
	partial, err := db.Scan(t.Context(), Query{From: 1000, To: 11000, Room: "RM", Focus: "PA", Step: 5000}, func(r Record) { rows = append(rows, r) })
	if err != nil || partial || len(rows) != 4 {
		t.Fatal(err, partial, len(rows))
	}
	if rows[0].Observations != 2 || rows[0].FirstAt != 2000 || rows[0].At != 7500 || rows[0].Layers != "" || rows[0].Bucket {
		t.Fatal(rows[0])
	}
	if !rows[3].ContextOnly || rows[3].At != 900 || rows[3].PeerName != "Guest" {
		t.Fatal(rows[3])
	}
	if rows[1].At != 4000 || rows[1].Kind != "connected" || rows[1].Observations != 0 {
		t.Fatal(rows[1])
	}
	if !rows[2].Bucket || rows[2].At != 5000 || rows[2].Bytes != 900 {
		t.Fatal(rows[2])
	}
}
