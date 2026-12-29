package store

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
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
			if !strings.Contains(sql, "kind!='deliveryStatus'") {
				t.Error("periodic health snapshots share the diagnostic event limit")
			}
			fmt.Fprintln(w, `{"at":4000,"kind":"connected","peer":"PA"}`)
		case strings.Contains(sql, "kind='deliveryStatus'"):
			if !strings.Contains(sql, "arrayDifference") || !strings.Contains(sql, "GROUP BY room,joinId") {
				t.Error("missing queue rollup")
			}
			fmt.Fprintln(w, `{"room":"RM","kind":"deliveryStatus","firstAt":1001,"lastAt":10001,"aliases":["PA","PB"],"snapshots":3,"peakPending":10,"dropped":5,"oldestMS":401,"longestGapMS":7000}`)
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
	if err != nil || partial || len(rows) != 6 {
		t.Fatal(err, partial, len(rows))
	}
	if rows[4].Peer != "PA" || rows[5].Peer != "PB" || rows[4].Delivery != rows[5].Delivery || rows[4].Delivery == nil || rows[4].Delivery.LongestGapMS != 7000 || rows[4].Delivery.Dropped != 5 || rows[4].Delivery.Snapshots != 3 {
		t.Fatal(rows[4:])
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

// Uses SELECT only. The synthetic data remains inside a ClickHouse query.
func TestClickHouseDeliveryScale(t *testing.T) {
	if os.Getenv("TEST_CLICKHOUSE_DELIVERY") != "1" || os.Getenv("CLICKHOUSE_URL") == "" {
		t.Skip("requires an explicit ClickHouse test endpoint")
	}
	c := clickhouse{url: os.Getenv("CLICKHOUSE_URL"), user: "default", password: os.Getenv("CLICKHOUSE_PASSWORD")}
	const input = ` FROM (
		SELECT 'room' AS room,'client' AS origin,'deliveryStatus' AS kind,
			toString(number%600) AS joinId,
			concat(if(number<72000,'old-','new-'),joinId) AS peer,
			toInt64(intDiv(number,600)*15000+1) AS at,
			multiIf(number=0,'bad',number=1,'v1/0/4398046511104/1/0/99',
					number=2,'v1/4/1/0/0/5',concat('v1/2/',toString(intDiv(number,600)),'/1/2/3000')) AS reason
		FROM numbers(144000)) WHERE 1`
	for _, detail := range []bool{false, true} {
		count := 0
		snapshots := map[string]int{}
		cut, err := c.read(t.Context(), deliveryQuery(input, detail), nil, scanDelivery, func(r Record) {
			count++
			d := r.Delivery
			if d == nil || r.At != 3585001 || r.Peer == "" || r.JoinID == "" {
				t.Fatalf("missing dimensions: %+v", r)
			}
			if !detail {
				if d.Snapshots != 0 {
					t.Fatal("unexpected details")
				}
				return
			}
			expected := 240
			if r.JoinID == "0" || r.JoinID == "1" {
				expected--
			}
			if d.Snapshots != expected || d.Dropped != 239 || d.StorageErrors != 1 || d.Failures != 2 || d.OldestMS != 3000 || d.LongestGapMS != 15000 || (r.JoinID == "2") != (d.PeakPending == 4) {
				t.Fatalf("join %s: %+v", r.JoinID, d)
			}
			snapshots[r.JoinID] = d.Snapshots
		})
		if err != nil || cut || count != 1200 || detail && len(snapshots) != 600 {
			t.Fatal(err, cut, count, len(snapshots))
		}
	}
}
