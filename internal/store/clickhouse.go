package store

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"

	"lk-media-observer/internal/telemetry"
)

type clickhouse struct{ url, user, password string }

const (
	scanStats = iota
	scanEvents
	scanBuckets
	scanDirectory
	scanDelivery
)

const schema = `CREATE TABLE IF NOT EXISTS observer_events (
id String, room String, name String, peer String, peerName String, publisher String, joinId String, track String, node String, kind String, origin String, dir String, source String, reason String, platform String, version String, layers String, at Int64, duration Int64, bytes Int64, rtx Int64, padding Int64, packets Int64, lost Int64, nacks Int64, pli Int64, width Int64, height Int64, rtt Float64, jitter Float64, fps Float64
) ENGINE=ReplacingMergeTree PARTITION BY toYYYYMMDD(fromUnixTimestamp64Milli(at))
ORDER BY (room,at,id) TTL toDateTime(intDiv(at,1000)) + INTERVAL 14 DAY DELETE`

// OpenClickHouse initializes the observer table over the ClickHouse HTTP API.
func OpenClickHouse(ctx context.Context, endpoint, user, password string) (Store, error) {
	c := clickhouse{url: endpoint, user: user, password: password}
	body, err := c.run(ctx, schema, nil, nil)
	if err != nil {
		return nil, err
	}
	if err = body.Close(); err != nil {
		return nil, err
	}
	// CREATE IF NOT EXISTS leaves existing installations untouched. Adding a
	// String column reads as empty on old parts and requires no row rewrite.
	body, err = c.run(ctx, "ALTER TABLE observer_events ADD COLUMN IF NOT EXISTS peerName String AFTER peer", nil, nil)
	if err != nil {
		return nil, err
	}
	return c, body.Close()
}

func (c clickhouse) run(ctx context.Context, sql string, body io.Reader, params url.Values) (io.ReadCloser, error) {
	if params == nil {
		params = url.Values{}
	}
	params.Set("query", sql)
	req, err := http.NewRequestWithContext(ctx, "POST", c.url+"/?"+params.Encode(), body)
	if err != nil {
		return nil, err
	}
	req.SetBasicAuth(c.user, c.password)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != 200 {
		defer res.Body.Close()
		msg, _ := io.ReadAll(io.LimitReader(res.Body, 600))
		return nil, fmt.Errorf("ClickHouse %d: %s", res.StatusCode, msg)
	}
	return res.Body, nil
}

func (c clickhouse) Insert(ctx context.Context, rows []telemetry.Row) error {
	var buf bytes.Buffer
	for _, row := range rows {
		if err := json.NewEncoder(&buf).Encode(row); err != nil {
			return err
		}
	}
	res, err := c.run(ctx, "INSERT INTO observer_events FORMAT JSONEachRow", &buf, url.Values{"async_insert": {"1"}, "wait_for_async_insert": {"1"}, "async_insert_busy_timeout_ms": {"200"}})
	if err != nil {
		return err
	}
	return res.Close()
}

func (c clickhouse) Scan(ctx context.Context, q Query, fn func(Record)) (bool, error) {
	where := " FROM observer_events FINAL WHERE at >= {a:Int64} AND at < {b:Int64}"
	params := url.Values{"param_a": {strconv.FormatInt(q.From, 10)}, "param_b": {strconv.FormatInt(q.To, 10)}}
	if q.Attempts {
		sql := "SELECT id,origin,kind,joinId,at,source,reason,duration,platform,version" + where + " AND room='' AND origin='client' AND kind='joinAttempt' ORDER BY at DESC,id DESC"
		return c.read(ctx, sql, params, scanEvents, fn)
	}
	if q.Room != "" {
		where += " AND room={room:String}"
		params.Set("param_room", q.Room)
	} else {
		where += " AND room!=''"
	}
	if q.Replay {
		params.Set("param_focus", q.Focus)
		joins := "SELECT DISTINCT joinId" + where + " AND origin='client' AND peer={focus:String} AND joinId!=''"
		sql := "SELECT *" + where + " AND (peer={focus:String} OR (origin='client' AND joinId IN (" + joins + "))) ORDER BY at,id"
		return c.read(ctx, sql, params, scanEvents, fn)
	}
	// Aggregate by subscription and by time independently. Returning all raw
	// samples to Go here would grow with participants × tracks × duration.
	const measures = `room,origin,dir,'sample' AS kind, count() AS observations,
	 sum(bytes) AS bytes,sum(rtx) AS rtx,sum(padding) AS padding,
	 sum(packets) AS packets,sum(lost) AS lost,sum(nacks) AS nacks,sum(pli) AS pli,
	 max(jitter) AS jitter,max(rtt) AS rtt`
	edgeCols, edgeGroup := "", ""
	if q.Room != "" {
		edgeCols = `,track,any(source) AS source,max(publisher) AS publisher,any(platform) AS platform,
		argMax(height,at) AS height,argMax(width,at) AS width,argMax(fps,at) AS fps,
		toJSONString(sumMap(JSONExtract(layers,'Map(String,UInt64)'))) AS layers`
		edgeGroup = ",track"
	}
	stat := "SELECT " + measures + ",peer,joinId,max(name) AS name,max(node) AS node,min(at) AS firstAt,max(at) AS lastAt" + edgeCols + where + " AND kind='sample' GROUP BY room,origin,dir,peer,joinId" + edgeGroup
	buckets := "SELECT " + measures + ",intDiv(at,{step:Int64})*{step:Int64} AS lastAt" + where + " AND kind='sample'"
	if q.Focus != "" {
		buckets += " AND peer={focus:String}"
		params.Set("param_focus", q.Focus)
	}
	buckets += " GROUP BY room,origin,dir,lastAt"
	params.Set("param_step", strconv.FormatInt(q.Step, 10))
	// Keep periodic telemetry outside the event limit. At a 15 s interval
	// 600 participants can produce 144,000 snapshots in one hour.
	queries := []string{stat, "SELECT *" + where + " AND kind!='sample' AND kind!='networkTrace' AND kind!='clockSync' AND kind!='deliveryStatus' ORDER BY at DESC"}
	if q.Room != "" {
		// Look up names and publication evidence outside the chart window only
		// for a single room. Collapse prior subscriptions to a track owner.
		directory := `SELECT room,origin,kind,track,dir,source,
            if(peerName!='' OR kind='track_published' OR dir='up',peer,'') AS subject,
            argMax(peerName,tuple(at,id)) AS lastName, argMax(publisher,tuple(at,id)) AS lastPublisher,
            max(at) AS lastAt
            FROM observer_events FINAL WHERE room={room:String} AND at<{a:Int64}
            AND (peerName!='' OR (track!='' AND (kind='track_published' OR (kind='sample' AND dir='up')
              OR (kind!='sample' AND publisher!=''))))
            GROUP BY room,origin,kind,track,dir,source,subject`
		directory = "SELECT room,origin,kind,track,dir,source,subject AS peer,lastName AS peerName,lastPublisher AS publisher,lastAt FROM (" + directory + ")"
		queries = append(queries, buckets, directory)
	}
	partial := false
	for idx, sql := range queries {
		cut, err := c.read(ctx, sql, params, idx, fn)
		if err != nil {
			return false, err
		}
		partial = partial || cut
	}
	cut, err := c.read(ctx, deliveryQuery(where, q.Room != ""), params, scanDelivery, fn)
	return partial || cut, err
}

func deliveryQuery(where string, details bool) string {
	const projection = `SELECT room,joinId,'deliveryStatus' AS kind,'client' AS origin,groupUniqArray(peer) AS aliases,min(at) AS firstAt,max(at) AS lastAt`
	where += " AND kind='deliveryStatus' AND origin='client' AND joinId!=''"
	if !details {
		return projection + where + " GROUP BY room,joinId"
	}
	// Only accept the fields understood by report.recordHealth. Each counter
	// is unsigned and bounded to 42 bits. Sort across SID changes within a join.
	return projection + `,
		count() AS snapshots, max(counters[1]) AS peakPending,
		max(counters[2]) AS dropped, max(counters[3]) AS storageErrors,
		max(counters[4]) AS failures, max(counters[5]) AS oldestMS,
		arrayMax(arrayDifference(arraySort(groupArray(at)))) AS longestGapMS
	FROM (SELECT room,joinId,peer,at,
		arrayMap(x -> toUInt64OrZero(x), arraySlice(splitByChar('/',reason),2)) AS counters` +
		where + ` AND match(reason,'^v1(/[0-9]{1,13}){5}$'))
	WHERE arrayAll(x -> x < 4398046511104,counters)
	GROUP BY room,joinId`
}

func (c clickhouse) read(ctx context.Context, sql string, params url.Values, idx int, fn func(Record)) (bool, error) {
	res, err := c.run(ctx, sql+" LIMIT 100001 SETTINGS prefer_column_name_to_alias=1,output_format_json_quote_64bit_integers=0 FORMAT JSONEachRow", nil, params)
	if err != nil {
		return false, err
	}
	defer res.Close()
	d := json.NewDecoder(res)
	for i := 0; ; i++ {
		var e struct {
			telemetry.Row
			Delivery
			Aliases                       []string
			FirstAt, LastAt, Observations int64
		}
		err = d.Decode(&e)
		if err == io.EOF {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		if i == 100000 {
			return true, nil
		}
		record := Record{Row: e.Row}
		if idx != scanEvents {
			record.At = e.LastAt
			record.FirstAt = e.FirstAt
			record.Observations = e.Observations
			record.Bucket = idx == scanBuckets
			record.ContextOnly = idx == scanDirectory
		}
		if record.Layers == "{}" {
			record.Layers = ""
		}
		if idx == scanDelivery {
			record.Delivery = &e.Delivery
			for _, sid := range e.Aliases {
				record.Peer = sid
				fn(record)
			}
			continue
		}
		fn(record)
	}
}
