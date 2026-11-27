package metrics

import "github.com/prometheus/client_golang/prometheus"

// PoolStats is the slice of pgxpool.Stat the pool gauge needs.
type PoolStats struct {
	Idle, InUse, Max int32
}

// WatchPool exposes a connection pool's state. stats is called at scrape time,
// so an idle API does no background work for it.
func (r *Registry) WatchPool(stats func() PoolStats) {
	if r == nil || stats == nil {
		return
	}
	r.prom.MustRegister(poolCollector{
		desc:  prometheus.NewDesc(string(APIDBPoolConnections), definitionFor(APIDBPoolConnections).Help, []string{"state"}, nil),
		stats: stats,
	})
}

type poolCollector struct {
	desc  *prometheus.Desc
	stats func() PoolStats
}

func (c poolCollector) Describe(ch chan<- *prometheus.Desc) { ch <- c.desc }

func (c poolCollector) Collect(ch chan<- prometheus.Metric) {
	s := c.stats()
	for state, value := range map[string]int32{"idle": s.Idle, "in_use": s.InUse, "max": s.Max} {
		ch <- prometheus.MustNewConstMetric(c.desc, prometheus.GaugeValue, float64(value), state)
	}
}

func definitionFor(name Name) Definition {
	for _, def := range definitions {
		if def.Name == name {
			return def
		}
	}
	return Definition{}
}
